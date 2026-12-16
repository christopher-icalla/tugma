import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalJson, sha256 } from "./canonical.js";
import { ledgersIn } from "./coverage.js";
import { EVENT_TYPES } from "./decode.js";
import { ConfigError } from "./errors.js";
import { contentHash, EVENT_FORMAT, EVENT_FORMAT_VERSION, toRecord } from "./record.js";

export const ARCHIVE_FORMAT = "tugma.event-archive";
export const ARCHIVE_FORMAT_VERSION = 1;
export const FILES = Object.freeze({
  events: "events.jsonl",
  manifest: "manifest.json",
  eventSchema: "event.v1.schema.json",
  manifestSchema: "manifest.v1.schema.json",
});

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { name, version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const SDK = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).dependencies["@stellar/stellar-sdk"];

/** Everything about an archive that can be worked out from its records. The verifier works it out again. */
export function describeEvents(records, jsonl) {
  const types = Object.fromEntries(EVENT_TYPES.map((t) => [t, records.filter((r) => r.type === t && !r.decode_error).length]));
  return {
    file: FILES.events,
    format: EVENT_FORMAT,
    format_version: EVENT_FORMAT_VERSION,
    count: records.length,
    by_type: types,
    undecoded: records.filter((r) => r.decode_error).length,
    packages: new Set(records.filter((r) => r.type === "attested" && r.topics).map((r) => `${r.topics.org}/${r.topics.package_id}`)).size,
    first_event_id: records[0]?.event_id ?? null,
    last_event_id: records.at(-1)?.event_id ?? null,
    bytes: Buffer.byteLength(jsonl),
    sha256: sha256(jsonl),
    content_sha256: contentHash(records),
  };
}

/** Who supplied the events, and when. */
export function describeSources(records) {
  const sources = new Map();
  for (const { provenance: p } of records) {
    const s = sources.get(p.source_endpoint) ?? { endpoint: p.source_endpoint, events: 0, first_captured_at: p.captured_at, last_captured_at: p.captured_at };
    s.events += 1;
    if (p.captured_at < s.first_captured_at) s.first_captured_at = p.captured_at;
    if (p.captured_at > s.last_captured_at) s.last_captured_at = p.captured_at;
    sources.set(p.source_endpoint, s);
  }
  return [...sources.values()].sort((a, b) => a.endpoint.localeCompare(b.endpoint));
}

/**
 * Publishes a store as an archive folder: the events as JSON Lines, a manifest
 * saying what they cover and where they came from, and the two schemas.
 * An existing folder is never changed: a correction is a new version.
 */
export function exportArchive(store, out, { archiveVersion, notes = null, now = () => new Date() }) {
  if (!/^\d+\.\d+\.\d+$/.test(archiveVersion ?? "")) throw new ConfigError("An archive needs a version like 1.0.0 (--archive-version).");
  const dir = resolve(out);
  if (existsSync(dir) && readdirSync(dir).length > 0) throw new ConfigError(`${dir} isn't empty. Published archives are never changed; use a new folder and version.`);
  const meta = store.meta();
  const coverage = store.coverage();
  if (coverage.through === null) throw new ConfigError("Nothing was collected yet, so there is nothing to export.");

  const ids = { contractId: meta.contract_id, networkPassphrase: meta.network_passphrase };
  // An event past the last finished ledger is real, but its ledger may hold more: leave it for the next version.
  const records = [...store.events()].filter((e) => e.ledger >= coverage.from && e.ledger <= coverage.through).map((e) => toRecord(e, ids));
  const jsonl = records.map((r) => `${canonicalJson(r)}\n`).join("");
  const scans = store.scans();

  const manifest = {
    format: ARCHIVE_FORMAT,
    format_version: ARCHIVE_FORMAT_VERSION,
    archive_version: archiveVersion,
    created_at: now().toISOString(),
    notes,
    network_passphrase: meta.network_passphrase,
    contract_id: meta.contract_id,
    event_types: [...EVENT_TYPES],
    coverage: {
      from_ledger: coverage.from,
      through_ledger: coverage.through,
      complete: coverage.missing.length === 0,
      ledgers_read: ledgersIn(coverage.segments),
      ledgers_missing: ledgersIn(coverage.missing),
      segments: coverage.segments.map((s) => ({ from_ledger: s.from, through_ledger: s.through })),
      missing: coverage.missing.map((s) => ({ from_ledger: s.from, through_ledger: s.through })),
      // Kept even once a replay closed them: the reader should know history was nearly lost.
      gaps_detected: store.gapsDetected().map(({ id: _, ...g }) => g),
    },
    events: describeEvents(records, jsonl),
    provenance: {
      collector: { name, version, stellar_sdk: SDK, node: process.versions.node },
      sources: describeSources(records),
      scans: scans.map(({ id: _, ...s }) => s),
      pages: scans.reduce((n, s) => n + s.pages, 0),
      empty_pages: scans.reduce((n, s) => n + s.empty_pages, 0),
    },
    schemas: { event: FILES.eventSchema, manifest: FILES.manifestSchema },
  };

  // Written aside and moved into place, so a crash never leaves half an archive under its name.
  const partial = `${dir}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  writeFileSync(join(partial, FILES.events), jsonl);
  writeFileSync(join(partial, FILES.manifest), `${JSON.stringify(manifest, null, 2)}\n`);
  for (const f of [FILES.eventSchema, FILES.manifestSchema]) cpSync(join(ROOT, "schema", f), join(partial, f));
  rmSync(dir, { recursive: true, force: true });
  renameSync(partial, dir);
  return manifest;
}
