#!/usr/bin/env node
/**
 * Writes the twelve compatibility fixtures to test/compat/fixtures/.
 * Each one is a complete case: the files a reviewer would check, the contract
 * state to check them against, and the verdict every interface (library, CLI,
 * browser) must reach. Run again only to change a fixture on purpose:
 *   node test/compat/build-fixtures.mjs
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as sdk from "@stellar/stellar-sdk";
import { canonicalJson } from "../../src/canonical.js";
import { sha256Hex } from "../../src/hash.js";
import { exportMessage } from "../../src/signature.js";

const OUT = new URL("./fixtures/", import.meta.url);
const CONTRACT = "CC734HZAIWGKKFFD5CZNY73EC3YJJZYDK6IJQQLCZUOSD34U3SY33ZTH";
const ORG = "org_3f9c0b1e7a2d4c58b6e1f0a9d2c3b4e5";
const ATTESTER = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const PASSPHRASE = "Test SDF Network ; September 2015";
// A fixed key for signed exports: fixtures only, never used on any network.
const EXPORTER = sdk.Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(7));

const { vectors } = JSON.parse(readFileSync(new URL("../vectors.json", import.meta.url), "utf8"));

async function evidenceItem(id, hashInput) {
  return {
    format: "tugma.evidence-item",
    format_version: 1,
    evidence_id: id,
    org: ORG,
    content_hash: await sha256Hex(canonicalJson(hashInput)),
    hash_input: hashInput,
    canonical_hash_input: canonicalJson(hashInput),
  };
}

async function pkg(manifest) {
  const canonical_manifest = canonicalJson(manifest);
  const [period_start, period_end] = manifest.period;
  return {
    format: "tugma.evidence-package",
    format_version: 1,
    package_id: `pkg-${period_start}-${period_end}`,
    period_start,
    period_end,
    org: ORG,
    canonical_hash: await sha256Hex(canonical_manifest),
    hash_algorithm: "sha256",
    canonicalization: "json-sorted-keys-compact-utf8",
    network: { name: "TESTNET", passphrase: PASSPHRASE, contract_id: CONTRACT },
    manifest,
    canonical_manifest,
  };
}

function attestation(bundle, version, over = {}) {
  return {
    org: bundle.org,
    package_id: bundle.package_id,
    version,
    hash: bundle.canonical_hash,
    period_start: bundle.period_start,
    period_end: bundle.period_end,
    attester: ATTESTER,
    attested_at: "2026-12-10T03:00:00.000Z",
    attested_ledger: 6200000 + version,
    verifier: null,
    verified_at: null,
    ...over,
  };
}

function sign(bundle, over = {}) {
  const fields = { package_id: bundle.package_id, org: bundle.org, canonical_hash: bundle.canonical_hash, network_passphrase: PASSPHRASE, exported_at: "2026-12-12T08:00:00.000Z", ...over };
  const message = exportMessage(fields);
  return { scheme: "sep53", signer: EXPORTER.publicKey(), message, signature: Buffer.from(EXPORTER.signMessage(message)).toString("base64") };
}

const clone = (x) => structuredClone(x);
const fixtures = [];
const add = (id, covers, description, kind, chain, input, expected) =>
  fixtures.push({ id, covers, description, kind, chain: { contract_id: CONTRACT, ...chain }, input, expected });

// A package with one evidence record listed in its manifest.
const item = await evidenceItem("ev_0001", { title: "Access review Q1", sha256_of_file: "b".repeat(64), uploaded_at: "2026-02-03T10:00:00Z" });
const manifest = clone(vectors[0].input);
manifest.evidence = [...(manifest.evidence ?? []), `${item.evidence_id}:${item.content_hash}`].sort();
const original = await pkg(manifest);
const attested = { attestations: [attestation(original, 1)] };

add("01-original", "original", "An unchanged export of an attested package.", "package", attested, { package: original },
  { status: "VALID", valid: true, exit: 0 });

const modified = clone(original);
modified.manifest.controls = modified.manifest.controls.slice(0, -1);
add("02-modified", "modified", "The manifest was edited after export; the declared hash was left alone.", "package", attested, { package: modified },
  { status: "TAMPERED", valid: false, exit: 1 });

const rehashed = clone(modified);
rehashed.canonical_manifest = canonicalJson(rehashed.manifest);
rehashed.canonical_hash = await sha256Hex(rehashed.canonical_manifest);
add("03-modified-rehashed", "modified", "The manifest was edited and its declared hash recomputed to match: nothing on-chain has that hash.", "package", attested, { package: rehashed },
  { status: "NOT_ATTESTED", valid: false, exit: 1 });

add("04-mismatched-period", "mismatched", "The hash is attested, but for a different period than the file claims.", "package",
  { attestations: [attestation(original, 1, { period_end: "2026-06-30" })] }, { package: original },
  { status: "MISMATCH", valid: false, exit: 1 });

const malformed = clone(original);
malformed.format_version = 2;
add("05-malformed", "malformed", "Not format version 1: refused before anything is looked up.", "package", attested, { package: malformed },
  { status: "INVALID_FILE", valid: false, exit: 2 });

const signed = clone(original);
signed.export_signature = sign(original);
add("06-signed", "signed", "A signed export by an authorized signer.", "package",
  { ...attested, signers: [`${ORG}|${EXPORTER.publicKey()}`] }, { package: signed },
  { status: "VALID", valid: true, exit: 0, signer: EXPORTER.publicKey() });

const badSignature = clone(original);
badSignature.export_signature = sign(original, { canonical_hash: "c".repeat(64) });
add("07-signed-other-hash", "signed", "The export signature names a different package hash.", "package", attested, { package: badSignature },
  { status: "BAD_SIGNATURE", valid: false, exit: 1 });

add("08-document-valid", "per-document", "One evidence record, listed in an attested package.", "evidence", attested, { evidence: item, package: original },
  { status: "VALID", valid: true, exit: 0 });

const editedItem = clone(item);
editedItem.hash_input.title = "Access review Q2";
editedItem.canonical_hash_input = undefined;
delete editedItem.canonical_hash_input;
add("09-document-modified", "per-document", "The evidence record was changed after export.", "evidence", attested, { evidence: editedItem, package: original },
  { status: "TAMPERED", valid: false, exit: 1 });

const otherItem = await evidenceItem("ev_9999", { title: "Not in this package" });
add("10-document-not-listed", "per-document", "An intact evidence record that the package does not list.", "evidence", attested, { evidence: otherItem, package: original },
  { status: "NOT_IN_PACKAGE", valid: false, exit: 1 });

add("11-history-superseded", "history", "The file is version 1; version 2 of the package has since been attested.", "package",
  { attestations: [attestation(original, 1), attestation(original, 2, { hash: "d".repeat(64), attested_ledger: 6200100 })] }, { package: original },
  { status: "VALID", valid: true, exit: 0, latest_version: 2, history_count: 2 });

// Provenance: the published reference archive v1.0.0, pinned.
const refsDir = new URL("../../../docs/events/references/v1.0.0/", import.meta.url);
const data = readFileSync(new URL("references.jsonl", refsDir), "utf8");
const refs = data.trim().split("\n").map((l) => JSON.parse(l));
const first = refs[0];
const sameRefs = refs.filter((r) => r.org === first.org && r.package_id === first.package_id);
fixtures.push({
  id: "12-provenance-pinned-archive",
  covers: "provenance",
  description: "Reference archive v1.0.0 with its SHA-256 pinned, and the provenance of one package's versions plus a later version with no reference (a coverage gap).",
  kind: "provenance",
  chain: {
    contract_id: first.contract_id,
    attestations: [
      ...refs.map((r) => ({ org: r.org, package_id: r.package_id, version: r.version, hash: r.canonical_hash, period_start: "2026-02-01", period_end: "2026-02-01", attester: "GAUZNNA63ISAEWGCN672U3HHF4FLIX6JH7FGJPXT3UH5PDTOTDSPY5PR", attested_at: null, attested_ledger: r.ledger, verifier: null, verified_at: null })),
      { org: first.org, package_id: first.package_id, version: sameRefs.length + 1, hash: "e".repeat(64), period_start: "2026-02-01", period_end: "2026-02-01", attester: "GAUZNNA63ISAEWGCN672U3HHF4FLIX6JH7FGJPXT3UH5PDTOTDSPY5PR", attested_at: null, attested_ledger: 7000000, verifier: null, verified_at: null },
    ],
  },
  input: {
    archive: { manifest: readFileSync(new URL("manifest.json", refsDir), "utf8"), data },
    trusted_sha256: ["f1405220a046a9a54ad3e0486f77972f9cef1ecb20feb24077940a95743238cb"],
    package: { org: first.org, package_id: first.package_id },
  },
  expected: { status: "TRUSTED", valid: false, exit: 1, references: { CONFIRMED: refs.length, UNCONFIRMED: 0, REJECTED: 0 }, provenance: { CONFIRMED: sameRefs.length, UNCONFIRMED: 0, GAP: 1 } },
});

mkdirSync(OUT, { recursive: true });
for (const f of fixtures) writeFileSync(new URL(`${f.id}.json`, OUT), `${JSON.stringify(f, null, 2)}
`);
console.log(`wrote ${fixtures.length} fixtures`);
