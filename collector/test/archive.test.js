import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import { exportArchive, FILES } from "../src/archive.js";
import { catchUp } from "../src/collect.js";
import { ConfigError } from "../src/errors.js";
import { createSource } from "../src/rpc.js";
import { verifyArchive } from "../src/verify-archive.js";
import { malformed, setup, story } from "./helpers.js";

const schema = (name) => JSON.parse(readFileSync(join(import.meta.dirname, "..", "schema", name), "utf8"));
const ajv = new Ajv2020.default({ strict: false, allErrors: true });
const validEvent = ajv.compile(schema(FILES.eventSchema));
const validManifest = ajv.compile(schema(FILES.manifestSchema));

async function archived(t, chain = {}, { fromLedger = 950, limit = 5 } = {}) {
  const env = await setup(t, { events: story(), oldest: 900, latest: 1200, ...chain });
  const store = env.open();
  await catchUp(store, createSource(env.config), { fromLedger, limit });
  const out = join(env.dir, "archive");
  const manifest = exportArchive(store, out, { archiveVersion: "1.0.0" });
  const read = (f) => readFileSync(join(out, f), "utf8");
  return { ...env, store, out, manifest, records: read(FILES.events).trim().split("\n").map((l) => JSON.parse(l)), read };
}

test("exports every event, described by schemas that travel with the archive", async (t) => {
  const { out, manifest, records } = await archived(t);
  assert.deepEqual(readdirSync(out).sort(), Object.values(FILES).sort());
  for (const r of records) assert.ok(validEvent(r), JSON.stringify(validEvent.errors));
  assert.ok(validManifest(manifest), JSON.stringify(validManifest.errors));
  assert.deepEqual([manifest.events.count, manifest.events.packages, manifest.events.by_type], [17, 7, { attested: 7, countersigned: 7, signer_changed: 3 }]);
  assert.equal(manifest.coverage.complete, true);
  assert.equal(manifest.provenance.pages, 4);
  assert.deepEqual(verifyArchive(out).checks.filter((c) => !c.ok), []);
});

test("the schema refuses events that aren't the contract's", async (t) => {
  const { records } = await archived(t);
  const [signer, , attested] = records;
  for (const bad of [
    { ...attested, data: { ...attested.data, hash: "xyz" } },
    { ...attested, data: signer.data },
    { ...attested, provenance: undefined },
    { ...attested, extra: 1 },
    { ...attested, event_id: "5-1" },
  ]) {
    assert.equal(validEvent(JSON.parse(JSON.stringify(bad))), false);
  }
});

test("two people who collect the same ledgers on their own get the same content hash", async (t) => {
  const a = await archived(t);
  const b = await archived(t, { cursors: "opaque" }, { limit: 3 });
  assert.notEqual(a.manifest.events.sha256, b.manifest.events.sha256);
  assert.equal(a.manifest.events.content_sha256, b.manifest.events.content_sha256);
});

test("says which ledgers are missing", async (t) => {
  const { out, manifest } = await archived(t, { oldest: 1045 }, { fromLedger: 1000 });
  assert.ok(validManifest(manifest), JSON.stringify(validManifest.errors));
  assert.equal(manifest.coverage.complete, false);
  assert.equal(manifest.coverage.ledgers_missing, 46);
  assert.deepEqual(manifest.coverage.missing, [{ from_ledger: 1000, through_ledger: 1045 }]);
  assert.equal(manifest.coverage.gaps_detected[0].reason, "rpc-retention");
  assert.ok(verifyArchive(out).ok);
});

test("keeps an event of an unexpected shape as raw XDR, marked", async (t) => {
  const { records, manifest, out } = await archived(t, { events: [...story(), malformed(1150)] });
  const odd = records.find((r) => r.decode_error);
  assert.equal(odd.data, null);
  assert.ok(odd.raw.value_xdr);
  assert.ok(validEvent(odd), JSON.stringify(validEvent.errors));
  assert.equal(manifest.events.undecoded, 1);
  assert.ok(verifyArchive(out).ok);
});

test("never changes a published archive", async (t) => {
  const { store, out, read } = await archived(t);
  const before = read(FILES.manifest);
  assert.throws(() => exportArchive(store, out, { archiveVersion: "1.0.1" }), (e) => e instanceof ConfigError && /never changed/.test(e.message));
  assert.equal(read(FILES.manifest), before);
  assert.throws(() => exportArchive(store, `${out}-2`, { archiveVersion: "one" }), ConfigError);
  assert.equal(existsSync(`${out}-2`), false);
});

const edits = {
  "a changed data field": ({ lines }) => (lines[2] = lines[2].replace('"version":1', '"version":2')),
  "a removed event": ({ lines }) => lines.splice(3, 1),
  "a repeated event": ({ lines }) => lines.splice(3, 0, lines[3]),
  "events out of order": ({ lines }) => ([lines[3], lines[4]] = [lines[4], lines[3]]),
  "a later capture time": ({ lines }) => (lines[2] = lines[2].replace(/"captured_at":"\d{4}/, '"captured_at":"2099')),
  "a hidden gap": ({ manifest }) => (manifest.coverage.from_ledger -= 10),
  "a wider claim": ({ manifest }) => (manifest.coverage.through_ledger += 500),
  "another contract": ({ manifest }) => (manifest.contract_id = manifest.contract_id.replace(/^C./, "CB")),
  "a wrong count": ({ manifest }) => (manifest.events.by_type.attested += 1),
};
for (const [what, edit] of Object.entries(edits)) {
  test(`verification catches ${what}`, async (t) => {
    const { out, read } = await archived(t);
    const files = { lines: read(FILES.events).trimEnd().split("\n"), manifest: JSON.parse(read(FILES.manifest)) };
    edit(files);
    writeFileSync(join(out, FILES.events), `${files.lines.join("\n")}\n`);
    writeFileSync(join(out, FILES.manifest), JSON.stringify(files.manifest));
    assert.equal(verifyArchive(out).ok, false);
  });
}

test("verification reports a cut-off file and a missing folder, rather than crash", async (t) => {
  const { out, read } = await archived(t);
  writeFileSync(join(out, FILES.events), read(FILES.events).slice(0, -20));
  assert.match(verifyArchive(out).checks.at(-1).detail, /cut off/);
  assert.equal(verifyArchive(join(out, "nowhere")).ok, false);
});
