import assert from "node:assert/strict";
import { test } from "node:test";
import { catchUp, poll, replay } from "../src/collect.js";
import { ConfigError, IntegrityError, ProviderError } from "../src/errors.js";
import { createSource } from "../src/rpc.js";
import { attested, ids, pagesAsked, setup, story } from "./helpers.js";

const quick = { attempts: 2, retryDelayMs: 1 };

async function collector(t, chain, options = quick) {
  const env = await setup(t, chain);
  return { ...env, store: env.open(), source: createSource(env.config, options) };
}

test("collects everything over at least three pages, each event once", async (t) => {
  const chain = { events: story(), oldest: 900, latest: 1200 };
  const { store, source } = await collector(t, chain);
  const s = await catchUp(store, source, { fromLedger: 950, limit: 5 });
  assert.equal(s.pages, 4);
  assert.equal(s.events_seen, 17);
  assert.deepEqual(ids([...store.events()]), ids(chain.events));
  assert.deepEqual(store.coverage(), { from: 950, through: 1200, segments: [{ from: 950, through: 1200 }], missing: [] });
  // The first page asks by ledger and every later one by cursor, never both.
  const asked = pagesAsked(chain).map((r) => [r.params.startLedger !== undefined, r.params.pagination.cursor !== undefined]);
  assert.deepEqual(asked, [[true, false], [false, true], [false, true], [false, true]]);
});

test("goes on past empty pages in the middle of a scan", async (t) => {
  // Events at both ends and 30,000 silent ledgers between them, scanned 10,000 at a time.
  const chain = { events: [attested(1000, "pkg-early"), attested(40_000, "pkg-late")], oldest: 900, latest: 40_100 };
  const { store, source } = await collector(t, chain);
  const s = await catchUp(store, source, { fromLedger: 1000 });
  assert.deepEqual([s.pages, s.empty_pages, s.events_seen], [4, 2, 2]);
  assert.deepEqual(store.coverage().segments, [{ from: 1000, through: 40_100 }]);
});

test("keeps every event when a page ends in the middle of a ledger", async (t) => {
  const busy = Array.from({ length: 7 }, (_, i) => attested(1000, `pkg-${i}`, { transaction: i + 1 }));
  const chain = { events: busy, oldest: 900, latest: 1005 };
  const { store, source } = await collector(t, chain);
  const log = [];
  await catchUp(store, source, { fromLedger: 1000, limit: 3, log: (e) => log.push(e) });
  assert.equal(store.eventCount(), 7);
  // The ledger isn't called read until the page that finishes it.
  assert.deepEqual(log.map((e) => e.through_ledger), [null, null, 1005]);
});

test("goes on from the checkpoint with the same RPC's cursor, and asks for nothing twice", async (t) => {
  const chain = { events: story(), oldest: 900, latest: 1040 };
  const { store, source } = await collector(t, chain);
  await catchUp(store, source, { fromLedger: 950 });
  chain.latest = 1200;
  chain.requests.length = 0;
  const s = await catchUp(store, source);
  assert.equal(s.events_seen, s.events_new);
  assert.equal(store.eventCount(), 17);
  assert.ok(pagesAsked(chain)[0].params.pagination.cursor);
});

test("another RPC goes on by ledger, not with the first one's cursor", async (t) => {
  const chain = { events: story(), oldest: 900, latest: 1040 };
  const { store, source, config } = await collector(t, chain);
  await catchUp(store, source, { fromLedger: 950 });
  const { rpc } = await setup(t, { events: story(), oldest: 900, latest: 1200, cursors: "opaque" });
  await catchUp(store, createSource({ ...config, rpcUrl: rpc.url }, quick));
  assert.equal(store.eventCount(), 17);
  assert.deepEqual(store.coverage().missing, []);
  assert.equal(store.scans().length, 2);
});

for (const cursors of ["current", "event-cursor", "opaque"]) {
  test(`reads to the end from an RPC with ${cursors} cursors`, async (t) => {
    const chain = { events: story(), oldest: 900, latest: 1200, cursors };
    const { store, source } = await collector(t, chain);
    await catchUp(store, source, { fromLedger: 950, limit: 5 });
    assert.equal(store.eventCount(), 17);
    assert.deepEqual(store.coverage().segments, [{ from: 950, through: 1200 }]);
    assert.equal(store.checkpoint().next_ledger, 1201);
  });
}

test("stops rather than guess when an RPC doesn't say how far it looked", async (t) => {
  const chain = { events: [], oldest: 900, latest: 50_000, cursors: "no-cursor" };
  const { store, source } = await collector(t, chain);
  await assert.rejects(catchUp(store, source, { fromLedger: 1000 }), (e) => e instanceof ProviderError && /no cursor/.test(e.message));
  assert.equal(store.checkpoint(), null);
});

test("stops when an RPC repeats a page without getting anywhere", async (t) => {
  const chain = { events: [], oldest: 900, latest: 50_000 };
  const { store, source } = await collector(t, chain);
  const stuck = { events: [], latestLedger: 50_000, oldestLedger: 900, cursor: `${String(2000n << 32n).padStart(19, "0")}-4294967295` };
  chain.intercept = ({ method }) => (method === "getEvents" ? { result: stuck } : undefined);
  await assert.rejects(catchUp(store, source, { fromLedger: 1000 }), /same page twice/);
});

test("records ledgers the RPC dropped before the first run as a gap, and starts after them", async (t) => {
  const chain = { events: story(), oldest: 1045, latest: 1200 };
  const { store, source } = await collector(t, chain);
  const s = await catchUp(store, source, { fromLedger: 1000 });
  assert.deepEqual(s.gaps, [{ from: 1000, through: 1045, reason: "rpc-retention" }]);
  const { from, missing, segments } = store.coverage();
  assert.deepEqual({ from, missing, segments }, { from: 1000, missing: [{ from: 1000, through: 1045 }], segments: [{ from: 1046, through: 1200 }] });
});

for (const silentRetention of [false, true]) {
  test(`records a gap when retention passes the checkpoint and the RPC ${silentRetention ? "quietly skips ahead" : "refuses the cursor"}`, async (t) => {
    const chain = { events: story(), oldest: 900, latest: 1040, silentRetention };
    const { store, source } = await collector(t, chain);
    await catchUp(store, source, { fromLedger: 950 });
    Object.assign(chain, { oldest: 1060, latest: 1200 });
    const s = await catchUp(store, source);
    assert.equal(s.gaps.length, 1);
    assert.equal(s.gaps[0].from, 1041);
    assert.deepEqual(store.coverage().missing, [{ from: 1041, through: s.gaps[0].through }]);
    assert.ok(s.gaps[0].through >= 1059);
    assert.equal(store.gapsDetected()[0].reason, "rpc-retention");
  });
}

test("claims nothing about earlier ledgers when no start is given", async (t) => {
  const chain = { events: story(), oldest: 1045, latest: 1200 };
  const { store, source } = await collector(t, chain);
  await catchUp(store, source);
  assert.deepEqual(store.coverage().missing, []);
  assert.equal(store.coverage().from, 1046);
});

test("a replay changes nothing it has seen before, and leaves the checkpoint", async (t) => {
  const chain = { events: story(), oldest: 900, latest: 1200 };
  const { store, source } = await collector(t, chain);
  await catchUp(store, source, { fromLedger: 950 });
  const before = [[...store.events()], store.checkpoint(), store.coverage()];
  for (const limit of [3, 100]) {
    const s = await replay(store, source, { fromLedger: 950, limit });
    assert.deepEqual([s.events_seen, s.events_new], [17, 0]);
  }
  assert.deepEqual([[...store.events()], store.checkpoint(), store.coverage()], before);
});

test("a replay from an RPC with longer history closes a gap", async (t) => {
  const chain = { events: story(), oldest: 1045, latest: 1200 };
  const { store, source, config } = await collector(t, chain);
  await catchUp(store, source, { fromLedger: 1000 });
  const { rpc } = await setup(t, { events: story(), oldest: 1, latest: 1200 });
  const s = await replay(store, createSource({ ...config, rpcUrl: rpc.url }, quick), { fromLedger: 1000, toLedger: 1045 });
  assert.equal(s.events_new, 10);
  assert.equal(store.eventCount(), 17);
  assert.deepEqual(store.coverage().missing, []);
  assert.equal(store.gapsDetected().length, 1, "the gap stays on record");
});

test("a replay stores nothing past --to-ledger", async (t) => {
  const { store, source } = await collector(t, { events: story(), oldest: 900, latest: 1200 });
  await replay(store, source, { fromLedger: 1000, toLedger: 1020 });
  assert.ok([...store.events()].every((e) => e.ledger <= 1020));
  assert.equal(store.coverage().through, 1020);
});

test("refuses an event that changed since it was stored", async (t) => {
  const chain = { events: story(), oldest: 900, latest: 1200 };
  const { store, source } = await collector(t, chain);
  await catchUp(store, source, { fromLedger: 950 });
  const before = [...store.events()];
  chain.events[4] = { ...chain.events[4], txHash: "f".repeat(64) };
  await assert.rejects(replay(store, source, { fromLedger: 950 }), (e) => e instanceof IntegrityError && /tx_hash/.test(e.message));
  assert.deepEqual([...store.events()], before);
});

test("notices a reset network, but not an RPC a few ledgers behind", async (t) => {
  const chain = { events: [], oldest: 900, latest: 9_000 };
  const { store, source } = await collector(t, chain);
  await catchUp(store, source, { fromLedger: 950 });
  chain.latest = 8_995;
  await catchUp(store, source);
  Object.assign(chain, { oldest: 2, latest: 500 });
  await assert.rejects(catchUp(store, source), (e) => e instanceof IntegrityError && /reset/.test(e.message));
});

test("retries an RPC that is down, and keeps what it has when it stays down", async (t) => {
  const chain = { events: story(), oldest: 900, latest: 1200, down: 1 };
  const { store, source } = await collector(t, chain);
  await catchUp(store, source, { fromLedger: 950, limit: 5 });
  assert.equal(store.eventCount(), 17);
  const saved = store.checkpoint();
  chain.down = 99;
  await assert.rejects(catchUp(store, source), ProviderError);
  assert.deepEqual(store.checkpoint(), saved);
});

test("polls until stopped, through an outage, without writing while nothing happens", async (t) => {
  const chain = { events: story(), oldest: 900, latest: 1040 };
  const stop = new AbortController();
  const { store, source } = await collector(t, chain, { attempts: 1, signal: stop.signal });
  const seqs = [];
  let idle = 0;
  const step = { event: "" };
  chain.after = ({ method }) => {
    if (method !== "getEvents") return;
    idle += 1;
    if (idle === 4) seqs.push(store.checkpoint().seq);
    if (idle === 8) {
      seqs.push(store.checkpoint().seq);
      chain.down = 2;
      chain.latest = 1200;
    }
    if (idle === 11) stop.abort();
  };
  await poll(store, source, { fromLedger: 950, intervalMs: 1, signal: stop.signal, log: (e) => e.event === "rpc-unavailable" && (step.event = e.event) });
  assert.equal(seqs[0], seqs[1]);
  assert.equal(step.event, "rpc-unavailable");
  assert.equal(store.eventCount(), 17);
  assert.equal(store.scans().length, 1);
});

test("only goes back before its first ledger by replay", async (t) => {
  const { store, source } = await collector(t, { events: story(), oldest: 900, latest: 1200 });
  await catchUp(store, source, { fromLedger: 1000 });
  await catchUp(store, source, { fromLedger: 1000 });
  await assert.rejects(catchUp(store, source, { fromLedger: 950 }), (e) => e instanceof ConfigError && /replay/.test(e.message));
  await assert.rejects(replay(store, source, {}), ConfigError);
});
