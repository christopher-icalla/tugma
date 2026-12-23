import { toRecord } from "./record.js";
import { checkReference, referenceFromEvent, REJECT } from "./reference.js";
import { fetchTransaction } from "./transactions.js";

/**
 * Where a confirmed reference came from, as TUGMA shows it.
 * - TRUSTED_CAPTURE: the operator's own collector store, or an archive whose
 *   SHA-256 the operator pinned in configuration.
 * - CORROBORATED_IMPORT: any other archive, after a configured RPC or Horizon
 *   endpoint returned the same transaction and it passed every check.
 * - IMPORT: an imported candidate not corroborated (yet). Never confirmed.
 */
export const SOURCE = Object.freeze({ TRUSTED_CAPTURE: "TRUSTED_CAPTURE", CORROBORATED_IMPORT: "CORROBORATED_IMPORT", IMPORT: "IMPORT" });

const HEX64 = /^[0-9a-f]{64}$/;

/** Checksums pinned by the operator, from a comma- or space-separated list. Anything that isn't a SHA-256 is refused. */
export function parsePins(text) {
  const pins = String(text ?? "").split(/[\s,]+/).filter(Boolean).map((p) => p.toLowerCase());
  const bad = pins.find((p) => !HEX64.test(p));
  if (bad) throw new Error(`"${bad}" is not a SHA-256 checksum (64 hex characters).`);
  return new Set(pins);
}

/** An archive read with readImport(), as an origin of candidate references. */
export function archiveOrigin(dir, read, pins) {
  return { label: dir, kind: read.kind, sha256: read.sha256, trusted: pins.has(read.sha256), archive_version: read.manifest.archive_version, references: read.references };
}

/** The operator's own collector store, always trusted. Its Attested events have no transaction yet. */
export function storeOrigin(store, ids) {
  const records = [...store.events()].map((e) => toRecord(e, ids)).filter((r) => r.type === "attested" && !r.decode_error);
  return { label: store.path, kind: "store", sha256: null, trusted: true, archive_version: null, references: records.map(referenceFromEvent) };
}

const concerns = (ref, expected) =>
  (ref.org === expected.org && ref.package_id === expected.package_id && ref.version === expected.version) || ref.canonical_hash === expected.canonical_hash;

/**
 * Looks up the transaction reference of one on-chain version in the given
 * origins. `expected` is what the contract holds: org, package_id, version,
 * canonical_hash and ledger. `recorded` is a hash already on record, if any:
 * a confirmed reference that disagrees with it is a conflict, never a silent
 * replacement.
 *
 * @returns {Promise<object>} status CONFIRMED | UNCONFIRMED | NOT_FOUND | CONFLICT, with every candidate's outcome
 */
export async function lookupReference(expected, origins, config, { recorded = null, fetchTx = (hash) => fetchTransaction(hash, config) } = {}) {
  const candidates = [];
  const fetched = new Map();
  const networkCopy = async (hash) => {
    if (!fetched.has(hash)) fetched.set(hash, await fetchTx(hash));
    return fetched.get(hash);
  };

  for (const origin of origins) {
    for (const ref of origin.references.filter((r) => concerns(r, expected))) {
      const base = { origin: origin.label, kind: origin.kind, trusted: origin.trusted, transaction_hash: ref.transaction_hash, event_id: ref.event_id, reference: ref };
      const own = checkReference(ref, config, expected);
      const offline = own.ok || own.code === REJECT.MISSING_TRANSACTION;
      if (!offline) {
        candidates.push({ ...base, outcome: "REJECTED", code: own.code, detail: own.detail });
        continue;
      }
      if (own.ok && origin.trusted) {
        candidates.push({ ...base, outcome: "CONFIRMED", source: SOURCE.TRUSTED_CAPTURE, corroborated_by: null, detail: own.detail });
        continue;
      }
      // Untrusted, or trusted without a transaction to check: ask the network.
      const { transaction, tried } = await networkCopy(ref.transaction_hash);
      if (!transaction) {
        candidates.push({ ...base, outcome: "UNCONFIRMED", source: origin.trusted ? SOURCE.TRUSTED_CAPTURE : SOURCE.IMPORT, code: null,
          detail: `not corroborated: no configured endpoint returned transaction ${ref.transaction_hash} (${tried.map((t) => `${t.endpoint}: ${t.outcome}`).join("; ") || "none configured"})` });
        continue;
      }
      const { endpoint, via: _, ...tx } = transaction;
      const corroborated = { ...ref, transaction: tx };
      const net = checkReference(corroborated, config, expected);
      if (!net.ok) {
        candidates.push({ ...base, outcome: "REJECTED", code: net.code, detail: `${endpoint} contradicts it: ${net.detail}` });
        continue;
      }
      candidates.push({ ...base, reference: corroborated, outcome: "CONFIRMED", source: origin.trusted ? SOURCE.TRUSTED_CAPTURE : SOURCE.CORROBORATED_IMPORT, corroborated_by: endpoint, detail: net.detail });
    }
  }

  const confirmed = candidates.filter((c) => c.outcome === "CONFIRMED");
  const hashes = [...new Set(confirmed.map((c) => c.transaction_hash))];
  const conflicts = [];
  if (hashes.length > 1) conflicts.push(`candidates confirm different transactions: ${hashes.join(", ")}`);
  if (recorded && hashes.length === 1 && hashes[0] !== recorded) conflicts.push(`the recorded transaction ${recorded} differs from the confirmed ${hashes[0]}`);
  const summary = { expected, recorded, candidates: candidates.map(({ reference: _, ...c }) => c), conflicts };

  if (conflicts.length) return { status: "CONFLICT", source: null, reference: null, ...summary };
  if (confirmed.length) {
    // Prefer a trusted capture over a corroborated import when both agree.
    const best = confirmed.find((c) => c.source === SOURCE.TRUSTED_CAPTURE) ?? confirmed[0];
    return { status: "CONFIRMED", source: best.source, origin: best.origin, corroborated_by: best.corroborated_by, reference: best.reference, ...summary };
  }
  const open = candidates.find((c) => c.outcome === "UNCONFIRMED");
  if (open) return { status: "UNCONFIRMED", source: open.source, origin: open.origin, corroborated_by: null, reference: open.reference, ...summary };
  return { status: "NOT_FOUND", source: null, reference: null, ...summary };
}
