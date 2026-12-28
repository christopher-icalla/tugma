/**
 * Reference archives (format tugma.reference-archive v1, written by
 * tugma-collect references): a manifest and a references.jsonl data file.
 *
 * verifyReferenceArchive checks an archive offline, trusting none of its
 * claims, and says what each reference is worth:
 *   - the archive's SHA-256 is worked out from the data file's bytes, never read
 *     from the manifest; the archive is trusted only when that SHA-256 is one
 *     the caller pinned (their own capture);
 *   - every reference is checked like the collector and the API check it, and,
 *     with a chain reader, against what the contract holds for that version;
 *   - an untrusted archive's references stay unconfirmed candidates unless a
 *     network endpoint returns the same transaction and it passes every check.
 */
import { canonicalJson } from "./canonical.js";
import { sha256Bytes } from "./bytes.js";
import { checkReference, REFERENCE_FORMAT, REFERENCE_FORMAT_VERSION } from "./reference.js";

export const REFERENCE_ARCHIVE_FORMAT = "tugma.reference-archive";
export const REFERENCE_ARCHIVE_FORMAT_VERSION = 1;
export const REFERENCE_DATA_FILE = "references.jsonl";

const HEX64 = /^[0-9a-f]{64}$/;

/** Reads Horizon's copy of a transaction, for corroborating an untrusted archive. */
export function horizonTransactions(horizonUrl, fetchJson) {
  const base = String(horizonUrl).replace(/\/+$/, "");
  const get = fetchJson ?? (async (url) => {
    const res = await fetch(url);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Horizon ${res.status} for ${url}`);
    return res.json();
  });
  return async function transaction(hash) {
    const t = await get(`${base}/transactions/${hash}`);
    if (!t) return null;
    return { envelope_xdr: t.envelope_xdr, result_xdr: t.result_xdr, ledger: Number(t.ledger), successful: t.successful === true, endpoint: base };
  };
}

/**
 * @param {object} sdk  Stellar SDK
 * @param {{ manifest: object | string, data: string }} archive  the manifest (object or JSON text) and the data file's text
 * @param {{ networkPassphrase: string, contractId: string, trustedSha256?: string[], chain?: object,
 *           corroborate?: (hash: string) => Promise<object | null> }} options
 */
export async function verifyReferenceArchive(sdk, { manifest, data }, options) {
  const { networkPassphrase, contractId, trustedSha256 = [], chain = null, corroborate = null } = options;
  const checks = [];
  const check = (name, ok, detail) => (checks.push({ name, ok: Boolean(ok), detail }), Boolean(ok));
  const out = (extra) => {
    const ok = checks.every((c) => c.ok);
    const counts = { CONFIRMED: 0, UNCONFIRMED: 0, REJECTED: 0 };
    for (const r of extra.references ?? []) counts[r.provenance.status] += 1;
    return { status: !ok ? "INVALID" : extra.trusted ? "TRUSTED" : "UNTRUSTED", ok, checks, references: [], counts, ...extra };
  };

  let m = manifest;
  try {
    if (typeof m === "string") m = JSON.parse(m);
  } catch {
    check("Manifest", false, "the manifest is not JSON");
    return out({ sha256: null, trusted: false, manifest: null });
  }
  const bytes = new TextEncoder().encode(typeof data === "string" ? data : "");
  const sha256 = await sha256Bytes(bytes);
  const pinned = trustedSha256.map((s) => String(s).toLowerCase()).filter((s) => HEX64.test(s));
  const trusted = pinned.includes(sha256);
  const base = { sha256, trusted, manifest: m ?? null };

  if (!check("Format", m?.format === REFERENCE_ARCHIVE_FORMAT && m?.format_version === REFERENCE_ARCHIVE_FORMAT_VERSION,
    `expected ${REFERENCE_ARCHIVE_FORMAT} v${REFERENCE_ARCHIVE_FORMAT_VERSION}`)) return out(base);
  check("Network and contract", m.network_passphrase === networkPassphrase && m.contract_id === contractId,
    m.network_passphrase === networkPassphrase && m.contract_id === contractId
      ? `${contractId} on "${networkPassphrase}"`
      : `the archive is for ${m.contract_id} on "${m.network_passphrase}"; this check uses ${contractId}`);

  let references;
  try {
    const lines = String(data ?? "").split("\n");
    if (lines.pop() !== "") throw new Error("the last line is cut off");
    references = lines.map((line, i) => {
      let r;
      try {
        r = JSON.parse(line);
      } catch {
        throw new Error(`line ${i + 1} is not JSON`);
      }
      if (canonicalJson(r) !== line) throw new Error(`line ${i + 1} is not in canonical form`);
      return r;
    });
  } catch (e) {
    check("Reference lines", false, e.message);
    return out(base);
  }
  check("Reference lines", true, `${references.length} references, one canonical JSON object per line`);

  const totals = {
    file: REFERENCE_DATA_FILE,
    format: REFERENCE_FORMAT,
    format_version: REFERENCE_FORMAT_VERSION,
    count: references.length,
    packages: new Set(references.map((r) => `${r.org}/${r.package_id}`)).size,
    bytes: bytes.length,
    sha256,
  };
  const wrong = Object.keys(totals).filter((k) => canonicalJson(totals[k]) !== canonicalJson(m.references?.[k] ?? null));
  check("Manifest totals", wrong.length === 0, wrong.length ? `the manifest is wrong about: ${wrong.join(", ")}` : `SHA-256 ${sha256} (${trusted ? "pinned" : "not pinned"})`);
  const ordered = references.every((r, i) => i === 0 || String(references[i - 1].event_id) < String(r.event_id));
  check("Order", ordered, ordered ? "in event order, none twice" : "references are repeated or out of order");

  const network = { networkPassphrase, contractId };
  const rows = [];
  for (const ref of references) {
    let expected = null;
    if (chain) {
      const a = await chain.get(ref.org, ref.package_id, ref.version);
      expected = a
        ? { org: a.org, package_id: a.package_id, version: a.version, canonical_hash: a.hash, ledger: a.attested_ledger }
        : { org: ref.org, package_id: ref.package_id, version: ref.version, canonical_hash: null, ledger: null };
    }
    const result = expected && expected.canonical_hash === null
      ? { ok: false, code: "NO_ATTESTATION", detail: `the contract has no version ${ref.version} of ${ref.org}/${ref.package_id}` }
      : await checkReference(sdk, ref, network, expected);
    const archiveInfo = { sha256, event_id: ref.event_id ?? null, corroborated_by: null };
    let provenance;
    if (!result.ok) {
      provenance = { status: "REJECTED", source: null, note: `${result.code}: ${result.detail}`, archive: archiveInfo };
    } else if (trusted) {
      provenance = { status: "CONFIRMED", source: "TRUSTED_CAPTURE", note: null, archive: archiveInfo };
    } else {
      provenance = { status: "UNCONFIRMED", source: "IMPORT", note: "imported candidate: the archive is not pinned and no endpoint has corroborated it", archive: archiveInfo };
      if (corroborate) {
        try {
          const tx = await corroborate(ref.transaction_hash);
          if (!tx) provenance.note = "imported candidate: the network did not return this transaction";
          else {
            const again = await checkReference(sdk, { ...ref, transaction: { ...ref.transaction, ...tx } }, network, expected);
            if (again.ok) provenance = { status: "CONFIRMED", source: "CORROBORATED_IMPORT", note: null, archive: { ...archiveInfo, corroborated_by: tx.endpoint ?? null } };
            else provenance = { status: "REJECTED", source: null, note: `the network's copy fails: ${again.code}: ${again.detail}`, archive: archiveInfo };
          }
        } catch (e) {
          provenance.note = `imported candidate: corroboration failed (${e.message})`;
        }
      }
    }
    rows.push({
      org: ref.org,
      package_id: ref.package_id,
      version: ref.version,
      canonical_hash: ref.canonical_hash,
      ledger: ref.ledger,
      transaction_hash: ref.transaction_hash,
      check: result,
      provenance,
    });
  }
  const rejected = rows.filter((r) => !r.check.ok);
  check("References", rejected.length === 0, rejected.length
    ? rejected.map((r) => `${r.package_id} v${r.version}: ${r.check.code}`).join("; ")
    : `${rows.length} references, each matching its envelope and call result${chain ? " and the contract" : ""}`);
  return out({ ...base, references: rows });
}
