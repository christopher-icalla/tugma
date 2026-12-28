import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as sdk from "@stellar/stellar-sdk";
import { checkReference, REJECT } from "../src/reference.js";

const docs = (p) => new URL(`../../docs/events/references/${p}`, import.meta.url);
const fixtures = JSON.parse(readFileSync(docs("fixtures.json"), "utf8"));
const references = readFileSync(docs("v1.0.0/references.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const network = { networkPassphrase: fixtures.network_passphrase, contractId: fixtures.contract_id };

test("every published reference passes, against what the contract holds", async () => {
  assert.equal(fixtures.valid.length, 7);
  for (const v of fixtures.valid) {
    const ref = references.find((r) => r.transaction_hash === v.transaction_hash);
    const r = await checkReference(sdk, ref, network, v.expected);
    assert.equal(r.ok, true, `${v.transaction_hash}: ${r.detail}`);
  }
});

test("each shared fixture case is refused with the collector's and the API's code", async () => {
  assert.ok(fixtures.cases.length >= 12);
  for (const c of fixtures.cases) {
    const r = await checkReference(sdk, c.reference, network, c.expected);
    assert.equal(r.ok, false, c.name);
    assert.equal(r.code, c.code, c.name);
  }
});

test("codes are the shared set", () => {
  assert.deepEqual(new Set(fixtures.cases.map((c) => c.code)).difference(new Set(Object.values(REJECT))), new Set());
});

test("a reference is checked against itself when nothing is expected", async () => {
  assert.equal((await checkReference(sdk, references[0], network)).ok, true);
  assert.equal((await checkReference(sdk, null, network)).code, REJECT.MALFORMED);
});
