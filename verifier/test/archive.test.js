import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as sdk from "@stellar/stellar-sdk";
import { horizonTransactions, verifyReferenceArchive } from "../src/archive.js";
import { referenceProvenance } from "../src/provenance.js";

const dir = new URL("../../docs/events/references/v1.0.0/", import.meta.url);
const archive = { manifest: readFileSync(new URL("manifest.json", dir), "utf8"), data: readFileSync(new URL("references.jsonl", dir), "utf8") };
const PINNED = "f1405220a046a9a54ad3e0486f77972f9cef1ecb20feb24077940a95743238cb";
const network = { networkPassphrase: "Test SDF Network ; September 2015", contractId: "CDAAGUZXRMOUR5DUQ7OIZRPTIQIGXEMYE7IIX6NUSO4SWIYAWJWML6I3" };
const refs = archive.data.trim().split("\n").map((l) => JSON.parse(l));

/** The contract as the published references describe it. */
function chainFor(references, { extra = [] } = {}) {
  const rows = [...references.map((r) => ({ org: r.org, package_id: r.package_id, version: r.version, hash: r.canonical_hash, attested_ledger: r.ledger })), ...extra];
  return {
    contractId: network.contractId,
    async versionCount(org, pkg) { return rows.filter((r) => r.org === org && r.package_id === pkg).length; },
    async get(org, pkg, v) { return rows.find((r) => r.org === org && r.package_id === pkg && r.version === v) ?? null; },
  };
}

test("the published archive is trusted when its SHA-256 is pinned", async () => {
  const r = await verifyReferenceArchive(sdk, archive, { ...network, trustedSha256: [PINNED.toUpperCase()] });
  assert.equal(r.status, "TRUSTED");
  assert.equal(r.sha256, PINNED);
  assert.deepEqual(r.counts, { CONFIRMED: 7, UNCONFIRMED: 0, REJECTED: 0 });
  assert.ok(r.references.every((x) => x.provenance.source === "TRUSTED_CAPTURE" && x.provenance.archive.sha256 === PINNED));
});

test("without a pin, every reference is an unconfirmed candidate", async () => {
  const r = await verifyReferenceArchive(sdk, archive, network);
  assert.equal(r.status, "UNTRUSTED");
  assert.deepEqual(r.counts, { CONFIRMED: 0, UNCONFIRMED: 7, REJECTED: 0 });
  assert.equal(r.references[0].provenance.source, "IMPORT");
});

test("the network's own copy corroborates an unpinned archive, and a failing copy rejects it", async () => {
  const byHash = new Map(refs.map((x) => [x.transaction_hash, x.transaction]));
  const good = await verifyReferenceArchive(sdk, archive, { ...network, corroborate: async (h) => ({ ...byHash.get(h), endpoint: "https://horizon.example" }) });
  assert.deepEqual(good.counts, { CONFIRMED: 7, UNCONFIRMED: 0, REJECTED: 0 });
  assert.equal(good.references[0].provenance.source, "CORROBORATED_IMPORT");
  assert.equal(good.references[0].provenance.archive.corroborated_by, "https://horizon.example");

  const failed = await verifyReferenceArchive(sdk, archive, { ...network, corroborate: async (h) => ({ ...byHash.get(h), successful: false }) });
  assert.equal(failed.counts.REJECTED, 7);
  const missing = await verifyReferenceArchive(sdk, archive, { ...network, corroborate: async () => null });
  assert.match(missing.references[0].provenance.note, /did not return/);
});

test("Horizon's transaction record is read as a corroborating copy", async () => {
  const tx = refs[0].transaction;
  const fetch = horizonTransactions("https://horizon.example/", async (url) => {
    assert.equal(url, `https://horizon.example/transactions/${refs[0].transaction_hash}`);
    return { envelope_xdr: tx.envelope_xdr, result_xdr: tx.result_xdr, ledger: tx.ledger, successful: true };
  });
  assert.deepEqual(await fetch(refs[0].transaction_hash), { envelope_xdr: tx.envelope_xdr, result_xdr: tx.result_xdr, ledger: tx.ledger, successful: true, endpoint: "https://horizon.example" });
});

test("an archive that was changed, cut short or is for another contract is invalid", async () => {
  const edited = archive.data.replace(refs[0].canonical_hash, "0".repeat(64));
  assert.equal((await verifyReferenceArchive(sdk, { ...archive, data: edited }, { ...network, trustedSha256: [PINNED] })).status, "INVALID");
  assert.equal((await verifyReferenceArchive(sdk, { ...archive, data: archive.data.slice(0, -1) }, network)).status, "INVALID");
  const other = await verifyReferenceArchive(sdk, archive, { ...network, contractId: "CC734HZAIWGKKFFD5CZNY73EC3YJJZYDK6IJQQLCZUOSD34U3SY33ZTH" });
  assert.equal(other.checks.find((c) => c.name === "Network and contract").ok, false);
  assert.equal((await verifyReferenceArchive(sdk, { manifest: "{", data: "" }, network)).status, "INVALID");
});

test("with a chain reader, references are checked against the contract", async () => {
  const chain = chainFor(refs.map((r, i) => (i === 0 ? { ...r, ledger: r.ledger + 1 } : r)));
  const r = await verifyReferenceArchive(sdk, archive, { ...network, trustedSha256: [PINNED], chain });
  assert.equal(r.references[0].check.code, "LEDGER_MISMATCH");
  assert.equal(r.counts.REJECTED, 1);
  const none = await verifyReferenceArchive(sdk, archive, { ...network, chain: chainFor([]) });
  assert.equal(none.references[0].check.code, "NO_ATTESTATION");
});

test("provenance per version: confirmed, candidate and coverage gap", async () => {
  const pkg = refs[0];
  const archived = refs.filter((r) => r.org === pkg.org && r.package_id === pkg.package_id).length;
  const extra = [{ org: pkg.org, package_id: pkg.package_id, version: archived + 1, hash: "ab".repeat(32), attested_ledger: 7000000 }];
  const chain = chainFor(refs, { extra });
  const trusted = await verifyReferenceArchive(sdk, archive, { ...network, trustedSha256: [PINNED], chain });
  const p = await referenceProvenance(chain, pkg.org, pkg.package_id, [trusted]);
  assert.equal(p.version_count, archived + 1);
  assert.deepEqual(p.summary, { CONFIRMED: archived, UNCONFIRMED: 0, GAP: 1 });
  assert.equal(p.versions[0].provenance.source, "TRUSTED_CAPTURE");
  assert.equal(p.versions[0].provenance.transaction_hash, pkg.transaction_hash);
  assert.equal(p.versions.at(-1).provenance.status, "GAP");

  const untrusted = await verifyReferenceArchive(sdk, archive, { ...network, chain });
  const q = await referenceProvenance(chain, pkg.org, pkg.package_id, [untrusted]);
  assert.equal(q.versions[0].provenance.status, "UNCONFIRMED");
  const both = await referenceProvenance(chain, pkg.org, pkg.package_id, [untrusted, trusted]);
  assert.equal(both.versions[0].provenance.status, "CONFIRMED");
});
