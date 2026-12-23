import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import { main } from "../src/cli.js";
import { archiveOrigin, lookupReference, parsePins, SOURCE } from "../src/lookup.js";
import { readImport, REFERENCE_FILES, verifyReferenceArchive } from "../src/reference-archive.js";
import { checkReference, REJECT } from "../src/reference.js";

const DOCS = join(import.meta.dirname, "..", "..", "docs", "events");
const REFS = join(DOCS, "references", "v1.0.0");
const EVENTS = join(DOCS, "v1.0.0");
const fixtures = JSON.parse(readFileSync(join(DOCS, "references", "fixtures.json"), "utf8"));
const config = { networkPassphrase: fixtures.network_passphrase, contractId: fixtures.contract_id };
const refs = readImport(REFS);
const events = readImport(EVENTS);
const schema = (n) => JSON.parse(readFileSync(join(import.meta.dirname, "..", "schema", n), "utf8"));
const ajv = new Ajv2020.default({ strict: false, allErrors: true });

/** What the network would return for a transaction: the archived copy, or nothing (events and transactions gone). */
const networkHolding = (list) => async (hash) => {
  const ref = list.find((r) => r.transaction_hash === hash);
  return ref ? { transaction: { ...ref.transaction, endpoint: "https://horizon.test", via: "horizon" }, tried: [{ endpoint: "https://horizon.test", outcome: "found" }] } : { transaction: null, tried: [{ endpoint: "https://horizon.test", outcome: "not held" }] };
};
const offline = async () => {
  throw new Error("the network must not be asked");
};
const unavailable = async () => ({ transaction: null, tried: [{ endpoint: "https://soroban.test", outcome: "not held" }] });

test("the published reference archive is whole, and every line passes every check", () => {
  const v = verifyReferenceArchive(REFS);
  assert.deepEqual(v.checks.filter((c) => !c.ok), []);
  assert.equal(refs.references.length, 7);
  assert.equal(refs.sha256, refs.manifest.references.sha256);
  const line = ajv.compile(schema(REFERENCE_FILES.referenceSchema));
  const man = ajv.compile(schema(REFERENCE_FILES.manifestSchema));
  for (const r of refs.references) assert.ok(line(r), JSON.stringify(line.errors));
  assert.ok(man(refs.manifest), JSON.stringify(man.errors));
});

test("each shared fixture is refused with its code", () => {
  assert.ok(fixtures.cases.length >= 12);
  for (const c of fixtures.cases) assert.equal(checkReference(c.reference, config, c.expected).code, c.code, c.name);
  for (const v of fixtures.valid) assert.equal(checkReference(refs.references.find((r) => r.transaction_hash === v.transaction_hash), config, v.expected).ok, true);
});

test("a pinned archive is a trusted capture and needs no network", async () => {
  const origin = archiveOrigin(REFS, refs, parsePins(refs.sha256));
  const r = await lookupReference(fixtures.valid[1].expected, [origin], config, { fetchTx: offline });
  assert.equal(r.status, "CONFIRMED");
  assert.equal(r.source, SOURCE.TRUSTED_CAPTURE);
  assert.equal(r.reference.transaction_hash, fixtures.valid[1].transaction_hash);
});

test("an unpinned archive is only a candidate until the network returns the same transaction", async () => {
  const origin = archiveOrigin(REFS, refs, parsePins(""));
  const expected = fixtures.valid[2].expected;
  const corroborated = await lookupReference(expected, [origin], config, { fetchTx: networkHolding(refs.references) });
  assert.equal(corroborated.status, "CONFIRMED");
  assert.equal(corroborated.source, SOURCE.CORROBORATED_IMPORT);
  assert.equal(corroborated.corroborated_by, "https://horizon.test");

  const alone = await lookupReference(expected, [origin], config, { fetchTx: unavailable });
  assert.equal(alone.status, "UNCONFIRMED");
  assert.equal(alone.source, SOURCE.IMPORT);
  assert.match(alone.candidates[0].detail, /not corroborated/);
});

test("the network contradicting an imported claim refuses it", async () => {
  const origin = archiveOrigin(REFS, refs, parsePins(""));
  const failed = async (hash) => {
    const ref = refs.references.find((r) => r.transaction_hash === hash);
    return { transaction: { ...ref.transaction, successful: false, endpoint: "https://horizon.test" }, tried: [] };
  };
  const r = await lookupReference(fixtures.valid[0].expected, [origin], config, { fetchTx: failed });
  assert.equal(r.status, "NOT_FOUND");
  assert.equal(r.candidates[0].code, REJECT.NOT_SUCCESSFUL);
  assert.match(r.candidates[0].detail, /contradicts/);
});

test("a confirmed reference that differs from the recorded one is a conflict", async () => {
  const origin = archiveOrigin(REFS, refs, parsePins(refs.sha256));
  const r = await lookupReference(fixtures.valid[0].expected, [origin], config, { fetchTx: offline, recorded: "ab".repeat(32) });
  assert.equal(r.status, "CONFLICT");
  assert.equal(r.reference, null);
  assert.match(r.conflicts[0], /recorded transaction/);
});

test("a candidate that fails its own checks can't stand in for, or conflict with, a valid one", async () => {
  const trusted = archiveOrigin(REFS, refs, parsePins(refs.sha256));
  const other = { ...trusted, label: "other", references: [{ ...refs.references[0], transaction_hash: refs.references[1].transaction_hash, transaction: refs.references[1].transaction }] };
  const r = await lookupReference(fixtures.valid[0].expected, [trusted, other], config, { fetchTx: offline });
  assert.equal(r.status, "CONFIRMED");
  assert.equal(r.candidates.filter((c) => c.outcome === "REJECTED").length, 1);
});

test("a pinned event archive is trusted once each transaction is checked against the network", async () => {
  assert.equal(events.kind, "events");
  assert.equal(events.sha256, events.manifest.events.sha256);
  const origin = archiveOrigin(EVENTS, events, parsePins(events.sha256));
  const r = await lookupReference(fixtures.valid[3].expected, [origin], config, { fetchTx: networkHolding(refs.references) });
  assert.equal(r.status, "CONFIRMED");
  assert.equal(r.source, SOURCE.TRUSTED_CAPTURE);
  assert.equal(r.corroborated_by, "https://horizon.test");
  const gone = await lookupReference(fixtures.valid[3].expected, [origin], config, { fetchTx: unavailable });
  assert.equal(gone.status, "UNCONFIRMED");
});

test("with events and transactions unavailable, the 5 expected references come back from the trusted capture", async () => {
  const expected = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "docs", "validation", "reference-recovery", "expected.json"), "utf8"));
  assert.equal(expected.references.length, 5);
  const origin = archiveOrigin(REFS, refs, parsePins(refs.sha256));
  for (const e of expected.references) {
    const r = await lookupReference(e.expected, [origin], config, { fetchTx: unavailable });
    assert.equal(r.status, "CONFIRMED", e.expected.package_id);
    assert.equal(r.source, SOURCE.TRUSTED_CAPTURE);
    assert.equal(r.reference.transaction_hash, e.transaction_hash);
  }
});

test("pins must be SHA-256 checksums", () => {
  assert.throws(() => parsePins("abc"), /not a SHA-256/);
  assert.deepEqual([...parsePins(` ${"A".repeat(64)}, ${"b".repeat(64)}`)], ["a".repeat(64), "b".repeat(64)]);
});

const run = async (argv, env = {}) => {
  const lines = [];
  const code = await main(argv, { out: (l) => lines.push(l), err: (l) => lines.push(l), env });
  return { code, text: lines.join("\n") };
};
const lookupArgs = (i = 1) => {
  const e = fixtures.valid[i].expected;
  return ["lookup", "--contract", fixtures.contract_id, "--org", e.org, "--package", e.package_id, "--version", String(e.version), "--hash", e.canonical_hash, "--ledger", String(e.ledger), "--archive", REFS];
};

test("cli: verify-references, and lookup from a pinned archive with no network at all", async () => {
  assert.equal((await run(["verify-references", REFS])).code, 0);
  const r = await run([...lookupArgs(), "--trust-sha256", refs.sha256, "--rpc", "http://127.0.0.1:9", "--horizon", "off"]);
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /CONFIRMED: trusted local capture/);
  assert.match(r.text, new RegExp(fixtures.valid[1].transaction_hash));
});

test("cli: an unpinned archive that can't be corroborated stays unconfirmed (exit 2)", async () => {
  const r = await run([...lookupArgs(), "--rpc", "http://127.0.0.1:9", "--horizon", "off"]);
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /UNCONFIRMED: imported candidate/);
});

test("cli: a recorded hash that disagrees is reported as a conflict (exit 4)", async () => {
  const r = await run([...lookupArgs(), "--trust-sha256", refs.sha256, "--recorded", "cd".repeat(32), "--horizon", "off"]);
  assert.equal(r.code, 4, r.text);
  assert.match(r.text, /CONFLICT/);
});

test("cli: a changed archive no longer matches its pin", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tugma-refs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(REFS, dir, { recursive: true });
  const file = join(dir, REFERENCE_FILES.references);
  writeFileSync(file, readFileSync(file, "utf8").replace(fixtures.valid[1].transaction_hash, "ef".repeat(32)));
  const r = await run([...lookupArgs().slice(0, -1), dir, "--trust-sha256", refs.sha256, "--rpc", "http://127.0.0.1:9", "--horizon", "off"]);
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /untrusted/);
  assert.equal((await run(["verify-references", dir])).code, 4);
});
