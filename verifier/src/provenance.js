/**
 * Where each attested version's transaction reference comes from, in the
 * statuses the TUGMA app shows (docs/reference-provenance.md):
 *
 *   CONFIRMED    a checked reference from a pinned archive (TRUSTED_CAPTURE) or
 *                one the network corroborated (CORROBORATED_IMPORT)
 *   UNCONFIRMED  only an imported candidate (IMPORT), or archives that disagree
 *   GAP          no reference for a version that is on-chain; its ledger still
 *                locates it
 *
 * The canonical hash, version and ledger are always read from the contract.
 * Provenance is about the transaction reference only.
 */
const RANK = { CONFIRMED: 2, UNCONFIRMED: 1 };

/**
 * @param {object} chain  a chain reader
 * @param {string} org
 * @param {string} packageId
 * @param {object[]} archives  verifyReferenceArchive() results (checked with the same chain)
 */
export async function referenceProvenance(chain, org, packageId, archives = []) {
  const count = await chain.versionCount(org, packageId);
  const candidates = archives
    .filter((a) => a && a.status !== "INVALID")
    .flatMap((a) => a.references)
    .filter((r) => r.org === org && r.package_id === packageId && r.provenance.status !== "REJECTED");
  const versions = [];
  for (let v = 1; v <= count; v++) {
    const a = await chain.get(org, packageId, v);
    if (!a) continue;
    const refs = candidates.filter((r) => r.version === v && r.canonical_hash === a.hash && r.ledger === a.attested_ledger);
    const best = refs.toSorted((x, y) => RANK[y.provenance.status] - RANK[x.provenance.status])[0] ?? null;
    const hashes = new Set(refs.map((r) => r.transaction_hash));
    let provenance;
    if (!best) {
      provenance = { status: "GAP", source: null, transaction_hash: null, archive: null, note: `no reference for this version; ledger ${a.attested_ledger} still locates it` };
    } else if (hashes.size > 1) {
      provenance = { status: "UNCONFIRMED", source: best.provenance.source, transaction_hash: best.transaction_hash, archive: best.provenance.archive,
        note: `archives name ${hashes.size} different transactions for this version` };
    } else {
      provenance = { status: best.provenance.status, source: best.provenance.source, transaction_hash: best.transaction_hash, archive: best.provenance.archive, note: best.provenance.note };
    }
    versions.push({ version: a.version, canonical_hash: a.hash, ledger: a.attested_ledger, provenance });
  }
  const summary = { CONFIRMED: 0, UNCONFIRMED: 0, GAP: 0 };
  for (const v of versions) summary[v.provenance.status] += 1;
  return { org, package_id: packageId, version_count: count, versions, summary, contract_id: chain.contractId };
}
