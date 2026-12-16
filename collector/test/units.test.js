import assert from "node:assert/strict";
import { test } from "node:test";
import { progressOf } from "../src/collect.js";
import { redactEndpoint, resolveConfig, TESTNET } from "../src/config.js";
import { ledgersIn, mergeRanges, missingFrom } from "../src/coverage.js";
import { decodeEvent, eventFilters } from "../src/decode.js";
import { ConfigError } from "../src/errors.js";
import { formatEventId, parseEventId } from "../src/event-id.js";
import { attested, CONTRACT, countersigned, malformed, ORG, signerChanged, WALLET } from "./helpers.js";

test("event ids round-trip, and sort as text in ledger order", () => {
  // From the public Testnet RPC, ledger 6276053.
  const id = "0026955442382962688-0000000001";
  assert.deepEqual(parseEventId(id), { ledger: 6276053, transaction: 0, operation: 0, index: 1 });
  assert.equal(formatEventId(parseEventId(id)), id);
  assert.ok(formatEventId({ ledger: 9 }) < formatEventId({ ledger: 10 }));
  for (const bad of [null, "", "abc", "1-2-3", "12"]) assert.equal(parseEventId(bad), null);
});

test("ranges merge when they touch, and gaps are what is left", () => {
  const covered = [{ from: 10, through: 20 }, { from: 21, through: 30 }, { from: 40, through: 50 }, { from: 45, through: 47 }, { from: 9, through: 5 }];
  assert.deepEqual(mergeRanges(covered), [{ from: 10, through: 30 }, { from: 40, through: 50 }]);
  assert.deepEqual(missingFrom({ from: 5, through: 60 }, covered), [{ from: 5, through: 9 }, { from: 31, through: 39 }, { from: 51, through: 60 }]);
  assert.deepEqual(missingFrom({ from: 12, through: 18 }, covered), []);
  assert.equal(ledgersIn([{ from: 5, through: 9 }, { from: 31, through: 31 }]), 6);
});

test("reads the contract's three events from their XDR", () => {
  const read = (e) => decodeEvent(e.topic, e.value);
  assert.deepEqual(read(attested(255, "pkg-1")), {
    type: "attested",
    topics: { org: ORG, package_id: "pkg-1" },
    data: { version: 1, hash: "ff".repeat(32), attester: WALLET.attester },
    error: null,
  });
  assert.deepEqual(read(countersigned(5, "pkg-1")).data, { version: 1, verifier: WALLET.verifier });
  assert.deepEqual(read(signerChanged(5, WALLET.other, false)), { type: "signer_changed", topics: { org: ORG }, data: { signer: WALLET.other, authorized: false }, error: null });
});

test("says what is wrong with an event of another shape instead of guessing", () => {
  const bad = malformed(5);
  assert.deepEqual(decodeEvent(bad.topic, bad.value), { type: "attested", topics: null, data: null, error: "version: expected a version number" });
  const e = attested(5, "pkg-1");
  assert.match(decodeEvent(e.topic.slice(0, 2), e.value).error, /expected 3 topics, found 2/);
  assert.match(decodeEvent(e.topic, countersigned(5, "pkg-1").value).error, /unexpected data field verifier/);
  assert.ok(decodeEvent(["not xdr"], e.value).error);
});

test("asks the RPC only for this contract's three events", () => {
  const [filter] = eventFilters(CONTRACT);
  assert.deepEqual(filter.contractIds, [CONTRACT]);
  assert.deepEqual(filter.topics.map((t) => t.length), [3, 3, 2]);
});

test("progress comes from the cursor, not from how many events there were", () => {
  const end = (ledger) => `${String((BigInt(ledger) << 32n) | 0xffffffffn).padStart(19, "0")}-4294967295`;
  const page = (over) => ({ events: [], latest: 100, oldest: 1, cursor: end(50), ...over });
  const asked = { from: 10, cursor: null, limit: 2 };
  assert.deepEqual(progressOf(page(), asked), { through: 50, next: 51, atTip: false });
  assert.deepEqual(progressOf(page({ cursor: end(100) }), asked), { through: 100, next: 101, atTip: true });
  // A full page may have left its last ledger unfinished.
  const events = [{ ledger: 20 }, { ledger: 30 }];
  assert.deepEqual(progressOf(page({ events, cursor: formatEventId({ ledger: 30, index: 4 }) }), asked), { through: 29, next: 30, atTip: false });
  // A cursor past what this RPC says is its latest ledger can't count as read.
  assert.equal(progressOf(page({ cursor: end(120) }), asked).through, 100);
});

test("settings come from options, then the environment, then Testnet", () => {
  const env = { COLLECTOR_CONTRACT_ID: CONTRACT, COLLECTOR_RPC_URL: "" };
  assert.equal(resolveConfig({}, env).contractId, CONTRACT);
  assert.equal(resolveConfig({}, env).rpcUrl, TESTNET.rpcUrl);
  assert.equal(resolveConfig({ contractId: TESTNET.contractId }, env).contractId, TESTNET.contractId);
  for (const bad of [{ contractId: WALLET.other }, { rpcUrl: "ftp://x" }, { rpcUrl: "nope" }, { pageLimit: 0 }, { pageLimit: 10_001 }]) {
    assert.throws(() => resolveConfig(bad, {}), ConfigError);
  }
});

test("an access key in an RPC address is never kept", () => {
  assert.equal(redactEndpoint("https://soroban-testnet.stellar.org/"), "https://soroban-testnet.stellar.org");
  for (const url of ["https://rpc.example.com/v1/s3cret", "https://rpc.example.com/?apikey=s3cret", "https://user:s3cret@rpc.example.com"]) {
    assert.equal(redactEndpoint(url), "https://rpc.example.com/[redacted]");
  }
});
