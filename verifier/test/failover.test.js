import { test } from "node:test";
import assert from "node:assert/strict";
import * as sdk from "@stellar/stellar-sdk";
import { createChainReader, createFailover } from "../src/chain.js";
import { CONTRACT, ORG } from "./helpers.js";

const config = { rpcUrls: ["https://a.invalid", "https://b.invalid"], contractId: CONTRACT, networkPassphrase: sdk.Networks.TESTNET };
const count = (n) => ({ result: { retval: sdk.nativeToScVal(n, { type: "u32" }) } });
const down = (name) => ({ calls: 0, async simulateTransaction() { this.calls += 1; throw new Error(`${name} refused the connection`); } });
const up = (n) => ({ calls: 0, async simulateTransaction() { this.calls += 1; return count(n); } });

test("a failing endpoint is skipped and the next one answers", async () => {
  const a = down("a");
  const b = up(4);
  const reader = createChainReader(sdk, config, [a, b]);
  assert.deepEqual(reader.rpcUrls, ["https://a.invalid", "https://b.invalid"]);
  assert.equal(reader.rpcEndpoint, null);
  assert.equal(await reader.versionCount(ORG, "pkg"), 4);
  assert.equal(reader.rpcEndpoint, "https://b.invalid");
  assert.equal(a.calls, 2, "the first endpoint is retried before moving on");
});

test("the endpoint that answered is tried first next time", async () => {
  const a = down("a");
  const b = up(1);
  const reader = createChainReader(sdk, config, [a, b]);
  await reader.versionCount(ORG, "pkg");
  await reader.versionCount(ORG, "pkg");
  assert.equal(a.calls, 2);
  assert.equal(b.calls, 2);
});

test("a contract answer, even an error, is not failed over", async () => {
  const a = { calls: 0, async simulateTransaction() { this.calls += 1; return { error: "HostError: Error(Budget, ExceededLimit)" }; } };
  const b = up(9);
  const reader = createChainReader(sdk, config, [a, b]);
  await assert.rejects(reader.versionCount(ORG, "pkg"), /Contract read version_count failed/);
  assert.equal(b.calls, 0);
});

test("when every endpoint fails, the error names each one", async () => {
  const reader = createChainReader(sdk, config, [down("a"), down("b")]);
  await assert.rejects(reader.versionCount(ORG, "pkg"), /every Soroban RPC endpoint failed \(https:\/\/a\.invalid: a refused the connection; https:\/\/b\.invalid: b refused the connection\)/);
});

test("a single endpoint behaves as before: three attempts and the original error", async () => {
  const only = down("only");
  const reader = createChainReader(sdk, { rpcUrl: "https://only.invalid", contractId: CONTRACT, networkPassphrase: sdk.Networks.TESTNET }, only);
  await assert.rejects(reader.versionCount(ORG, "pkg"), /^Error: only refused the connection$/);
  assert.equal(only.calls, 3);
});

test("rpcUrls wins over rpcUrl, duplicates are dropped, and a URL is required", () => {
  const r = createChainReader(sdk, { rpcUrl: "https://x.invalid", rpcUrls: ["https://y.invalid", "https://y.invalid", " "], contractId: CONTRACT, networkPassphrase: sdk.Networks.TESTNET });
  assert.deepEqual(r.rpcUrls, ["https://y.invalid"]);
  assert.throws(() => createChainReader(sdk, { rpcUrls: [], contractId: CONTRACT, networkPassphrase: sdk.Networks.TESTNET }), /RPC URL is needed/);
});

test("createFailover on its own", async () => {
  const f = createFailover([{ url: "1", server: 1 }, { url: "2", server: 2 }], { delayMs: 0 });
  assert.equal(await f.call(async (s) => { if (s === 1) throw new Error("x"); return s * 10; }), 20);
  assert.equal(f.last, "2");
});
