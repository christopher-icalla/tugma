import assert from "node:assert/strict";
import { test } from "node:test";
import { catchUp } from "../src/collect.js";
import { ConfigError, IntegrityError } from "../src/errors.js";
import { createSource } from "../src/rpc.js";
import { openStore } from "../src/store.js";
import { WALLET, setup, story } from "./helpers.js";

const chain = () => ({ events: story(), oldest: 900, latest: 1200 });

test("a page that can't be written whole is not written at all", async (t) => {
  const env = await setup(t, chain());
  const store = env.open({
    hooks: {
      beforeCommit: () => {
        throw new Error("disk full");
      },
    },
  });
  await assert.rejects(catchUp(store, createSource(env.config), { fromLedger: 950 }), /disk full/);
  assert.deepEqual([store.eventCount(), store.checkpoint(), store.scans()], [0, null, []]);
});

test("two collectors can't move one checkpoint", async (t) => {
  const env = await setup(t, chain());
  const a = env.open();
  const b = env.open();
  await catchUp(a, createSource(env.config), { fromLedger: 950 });
  const page = { mode: "collect", run: {}, endpoint: "http://x", events: [], from: 1201, through: 1300, checkpoint: { cursor: null, nextLedger: 1301, firstLedger: 950 } };
  assert.throws(() => b.commitPage({ ...page, expectedSeq: 0 }), (e) => e instanceof IntegrityError && /Another collector/.test(e.message));
  assert.equal(b.checkpoint().next_ledger, 1201);
});

test("a storage file belongs to one contract on one network", async (t) => {
  const env = await setup(t, chain());
  env.open().close();
  assert.throws(() => openStore(env.db, { ...env.config, networkPassphrase: "Another network" }), (e) => e instanceof ConfigError && /--db/.test(e.message));
  const reopened = env.open();
  assert.equal(reopened.meta().contract_id, env.config.contractId);
});

test("says so when the storage file can't be opened", () => {
  assert.throws(() => openStore("no/such/folder/x.db", { contractId: WALLET.other, networkPassphrase: "x" }), ConfigError);
});
