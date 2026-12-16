import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { catchUp } from "../src/collect.js";
import { createSource } from "../src/rpc.js";
import { CONTRACT, ids, setup, story } from "./helpers.js";

const CHILD = join(import.meta.dirname, "crash-child.js");

/** Runs the real command line in another process, set to be killed. */
const runAndKill = (env, when, page, ...more) =>
  new Promise((resolve) => {
    const args = [CHILD, when, String(page), "catch-up", "--rpc", env.rpc.url, "--contract", CONTRACT, "--db", env.db, "--page-limit", "5", ...more];
    const child = spawn(process.execPath, args, { stdio: "ignore" });
    child.on("exit", (code, signal) => resolve({ code, signal }));
  });

const chainOf = () => ({ events: story(), oldest: 900, latest: 1200 });

for (const { when, page, stored, seq } of [
  { when: "before", page: 1, stored: 0, seq: undefined },
  { when: "before", page: 3, stored: 10, seq: 2 },
  { when: "after", page: 3, stored: 15, seq: 3 },
]) {
  test(`killed just ${when} the commit of page ${page}: events and checkpoint agree, and a restart finishes`, async (t) => {
    const env = await setup(t, chainOf());
    const end = await runAndKill(env, when, page, "--from-ledger", "950");
    assert.notEqual(end.code, 0);

    const store = env.open();
    // All of a page or none of it: the checkpoint never points past events that aren't there.
    assert.equal(store.eventCount(), stored);
    assert.equal(store.checkpoint()?.seq, seq);
    assert.deepEqual(ids([...store.events()]), ids(env.rpc.chain.events).slice(0, stored));
    const next = store.checkpoint()?.next_ledger ?? 950;
    for (const e of env.rpc.chain.events.filter((e) => e.ledger < next)) assert.ok(ids([...store.events()]).includes(e.id));

    const s = await catchUp(store, createSource(env.config), { fromLedger: 950, limit: 5 });
    assert.equal(s.events_new, 17 - stored);
    assert.deepEqual(ids([...store.events()]), ids(env.rpc.chain.events));
    assert.deepEqual(store.coverage(), { from: 950, through: 1200, segments: [{ from: 950, through: 1200 }], missing: [] });
  });
}

test("killed on every page in turn, it still ends up with each event once", async (t) => {
  const env = await setup(t, chainOf());
  for (let i = 0; i < 4; i++) await runAndKill(env, i % 2 ? "before" : "after", 1, "--from-ledger", "950");
  const store = env.open();
  await catchUp(store, createSource(env.config), { limit: 5 });
  assert.deepEqual(ids([...store.events()]), ids(env.rpc.chain.events));
  assert.deepEqual(store.coverage().missing, []);
});

test("killed just before recording a gap, it finds and records the gap again", async (t) => {
  const env = await setup(t, { ...chainOf(), oldest: 1045 });
  await runAndKill(env, "before", 1, "--from-ledger", "1000");
  const store = env.open();
  assert.deepEqual(store.gapsDetected(), []);
  await catchUp(store, createSource(env.config), { fromLedger: 1000 });
  assert.equal(store.gapsDetected().length, 1);
  assert.deepEqual(store.coverage().missing, [{ from: 1000, through: 1045 }]);
});
