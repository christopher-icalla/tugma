import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ARCHIVE_FORMAT, FILES as EVENT_FILES } from "./archive.js";
import { canonicalJson, sha256 } from "./canonical.js";
import { ConfigError } from "./errors.js";
import { checkReference, referenceFromEvent, REFERENCE_FORMAT, REFERENCE_FORMAT_VERSION } from "./reference.js";
import { fetchTransaction } from "./transactions.js";
import { verifyArchive } from "./verify-archive.js";

export const REFERENCE_ARCHIVE_FORMAT = "tugma.reference-archive";
export const REFERENCE_ARCHIVE_FORMAT_VERSION = 1;
export const REFERENCE_FILES = Object.freeze({
  references: "references.jsonl",
  manifest: "manifest.json",
  referenceSchema: "reference.v1.schema.json",
  manifestSchema: "reference-manifest.v1.schema.json",
});

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { name, version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

/**
 * Adds each Attested event's transaction (envelope and result) to make a
 * reference, and keeps only references that pass every check. Run it while an
 * endpoint still holds the transactions: an RPC for about 7 days, Horizon longer.
 *
 * @returns {Promise<{ references: object[], skipped: { event_id: string, reason: string }[] }>}
 */
export async function buildReferences(records, config, { now = () => new Date(), log = () => {} } = {}) {
  const references = [];
  const skipped = [];
  for (const record of records.filter((r) => r.type === "attested" && !r.decode_error)) {
    const ref = referenceFromEvent(record);
    const { transaction, tried } = await fetchTransaction(ref.transaction_hash, config);
    if (!transaction) {
      skipped.push({ event_id: record.event_id, reason: `no endpoint holds transaction ${ref.transaction_hash} (${tried.map((t) => `${t.endpoint}: ${t.outcome}`).join("; ")})` });
      continue;
    }
    const { endpoint, via, ...tx } = transaction;
    ref.transaction = tx;
    ref.provenance = { ...ref.provenance, transaction_endpoint: endpoint, transaction_captured_at: now().toISOString() };
    const check = checkReference(ref, config);
    if (!check.ok) {
      skipped.push({ event_id: record.event_id, reason: `${check.code}: ${check.detail}` });
      continue;
    }
    log({ event: "reference", package_id: ref.package_id, version: ref.version, transaction_hash: ref.transaction_hash, via });
    references.push(ref);
  }
  return { references, skipped };
}

const line = (r) => `${canonicalJson(r)}\n`;
const sortKey = (r) => `${r.event_id}`;

/** Publishes references as a folder that is never changed afterwards: a correction is a new version. */
export function exportReferences(references, out, { archiveVersion, notes = null, contractId, networkPassphrase, source, now = () => new Date() }) {
  if (!/^\d+\.\d+\.\d+$/.test(archiveVersion ?? "")) throw new ConfigError("A reference archive needs a version like 1.0.0 (--archive-version).");
  const dir = resolve(out);
  if (existsSync(dir) && readdirSync(dir).length > 0) throw new ConfigError(`${dir} isn't empty. Published archives are never changed; use a new folder and version.`);
  const sorted = [...references].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  const jsonl = sorted.map(line).join("");
  const manifest = {
    format: REFERENCE_ARCHIVE_FORMAT,
    format_version: REFERENCE_ARCHIVE_FORMAT_VERSION,
    archive_version: archiveVersion,
    created_at: now().toISOString(),
    notes,
    network_passphrase: networkPassphrase,
    contract_id: contractId,
    references: describeReferences(sorted, jsonl),
    provenance: {
      collector: { name, version, node: process.versions.node },
      events_from: source,
      transaction_endpoints: [...new Set(sorted.map((r) => r.provenance.transaction_endpoint))].sort(),
    },
    schemas: { reference: REFERENCE_FILES.referenceSchema, manifest: REFERENCE_FILES.manifestSchema },
  };
  const partial = `${dir}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  writeFileSync(join(partial, REFERENCE_FILES.references), jsonl);
  writeFileSync(join(partial, REFERENCE_FILES.manifest), `${JSON.stringify(manifest, null, 2)}\n`);
  for (const f of [REFERENCE_FILES.referenceSchema, REFERENCE_FILES.manifestSchema]) cpSync(join(ROOT, "schema", f), join(partial, f));
  rmSync(dir, { recursive: true, force: true });
  renameSync(partial, dir);
  return manifest;
}

export function describeReferences(references, jsonl) {
  return {
    file: REFERENCE_FILES.references,
    format: REFERENCE_FORMAT,
    format_version: REFERENCE_FORMAT_VERSION,
    count: references.length,
    packages: new Set(references.map((r) => `${r.org}/${r.package_id}`)).size,
    bytes: Buffer.byteLength(jsonl),
    sha256: sha256(jsonl),
  };
}

/**
 * Reads an archive to import: a reference archive, or an event archive (whose
 * Attested events become references without a transaction yet). The checksum
 * is worked out from the data file's bytes, never taken from the manifest: it
 * is what an operator pins to trust an archive.
 *
 * @returns {{ kind: "references" | "events", manifest: object, sha256: string, references: object[] }}
 */
export function readImport(dir) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, REFERENCE_FILES.manifest), "utf8"));
  } catch (e) {
    throw new ConfigError(`${dir} has no readable manifest.json: ${e.message}`);
  }
  if (manifest.format === REFERENCE_ARCHIVE_FORMAT) {
    if (manifest.format_version !== REFERENCE_ARCHIVE_FORMAT_VERSION) throw new ConfigError(`${dir} is reference archive format v${manifest.format_version}; this tool reads v${REFERENCE_ARCHIVE_FORMAT_VERSION}.`);
    const raw = readFileSync(join(dir, REFERENCE_FILES.references), "utf8");
    return { kind: "references", manifest, sha256: sha256(raw), references: parseLines(raw) };
  }
  if (manifest.format === ARCHIVE_FORMAT) {
    const raw = readFileSync(join(dir, EVENT_FILES.events), "utf8");
    const verified = verifyArchive(dir);
    if (!verified.ok) throw new ConfigError(`${dir} is not a consistent event archive: ${verified.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join("; ")}`);
    const references = parseLines(raw).filter((r) => r.type === "attested" && !r.decode_error).map(referenceFromEvent);
    return { kind: "events", manifest, sha256: sha256(raw), references };
  }
  throw new ConfigError(`${dir} is neither a reference archive nor an event archive (format "${manifest.format}").`);
}

function parseLines(raw) {
  const lines = raw.split("\n");
  if (lines.pop() !== "") throw new ConfigError("The last line of the archive is cut off.");
  return lines.map((l, i) => {
    try {
      return JSON.parse(l);
    } catch {
      throw new ConfigError(`Line ${i + 1} of the archive is not JSON.`);
    }
  });
}

/**
 * Checks a reference archive offline, trusting none of its claims: every
 * reference is checked against its own envelope and result, and the manifest's
 * totals and checksum are worked out again.
 */
export function verifyReferenceArchive(dir) {
  const checks = [];
  const check = (n, ok, detail) => checks.push({ name: n, ok: Boolean(ok), detail });
  let read;
  try {
    read = readImport(dir);
  } catch (e) {
    check("Files", false, e.message);
    return { ok: false, checks, manifest: null };
  }
  if (read.kind !== "references") {
    check("Format", false, "this is an event archive; check it with tugma-collect verify");
    return { ok: false, checks, manifest: read.manifest };
  }
  const { manifest, references } = read;
  const config = { networkPassphrase: manifest.network_passphrase, contractId: manifest.contract_id };
  const bad = references.map((r, i) => ({ i, r, c: checkReference(r, config) })).filter((x) => !x.c.ok);
  check("References", bad.length === 0, bad.length ? bad.map((x) => `line ${x.i + 1}: ${x.c.code} (${x.c.detail})`).join("; ") : `${references.length} references, each matching its envelope and call result`);
  const order = references.every((r, i) => i === 0 || sortKey(references[i - 1]) < sortKey(r));
  check("Order", order, order ? "in event order, none twice" : "references are repeated or out of order");
  const raw = readFileSync(join(dir, REFERENCE_FILES.references), "utf8");
  const totals = describeReferences(references, raw);
  const wrong = Object.keys(totals).filter((k) => canonicalJson(totals[k]) !== canonicalJson(manifest.references?.[k] ?? null));
  check("Manifest totals", wrong.length === 0, wrong.length ? `the manifest is wrong about: ${wrong.join(", ")}` : `SHA-256 ${totals.sha256}`);
  return { ok: checks.every((c) => c.ok), checks, manifest };
}
