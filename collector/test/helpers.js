import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Address, nativeToScVal, StrKey, xdr } from "@stellar/stellar-sdk";
import { TESTNET } from "../src/config.js";
import { openStore } from "../src/store.js";
import { END_OF_LEDGER, formatEventId, parseEventId } from "../src/event-id.js";

export const ORG = "org_0123456789abcdef0123456789abcdef";
export const CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 7));
/** Made-up wallets: public keys only, nobody holds the secrets. */
export const WALLET = Object.fromEntries(["attester", "verifier", "other"].map((n, i) => [n, StrKey.encodeEd25519PublicKey(Buffer.alloc(32, i + 1))]));

const b64 = (v) => v.toXDR("base64");
const sym = (v) => nativeToScVal(v, { type: "symbol" });
const str = (v) => nativeToScVal(v, { type: "string" });
const u32 = (v) => nativeToScVal(v, { type: "u32" });
const addr = (v) => new Address(v).toScVal();
/** A contract struct as the host writes it: a map with symbol keys in order. */
const map = (o) => xdr.ScVal.scvMap(Object.keys(o).sort().map((k) => new xdr.ScMapEntry({ key: sym(k), val: o[k] })));

const event = (ledger, topics, value, { index = 0, transaction = 1 } = {}) => ({
  type: "contract",
  ledger,
  ledgerClosedAt: new Date(Date.UTC(2026, 11, 1) + ledger * 5000).toISOString().replace(".000Z", "Z"),
  contractId: CONTRACT,
  id: formatEventId({ ledger, transaction, index }),
  operationIndex: 0,
  transactionIndex: transaction,
  txHash: (ledger * 1000 + transaction).toString(16).padStart(64, "0"),
  topic: topics.map(b64),
  value: b64(value),
});

export const attested = (ledger, pkg, at) =>
  event(ledger, [sym("attested"), str(ORG), str(pkg)], map({ version: u32(1), hash: nativeToScVal(Buffer.alloc(32, ledger % 256)), attester: addr(WALLET.attester) }), at);
export const countersigned = (ledger, pkg, at) => event(ledger, [sym("countersigned"), str(ORG), str(pkg)], map({ version: u32(1), verifier: addr(WALLET.verifier) }), at);
export const signerChanged = (ledger, signer, authorized, at) => event(ledger, [sym("signer_changed"), str(ORG)], map({ signer: addr(signer), authorized: nativeToScVal(authorized) }), at);
/** An event with the right name and the wrong contents. */
export const malformed = (ledger) => event(ledger, [sym("attested"), str(ORG), str("pkg-x")], map({ version: str("one") }));

/** Seven packages, each attested and countersigned, with signer changes around them: 17 events. */
export function story(from = 1000, step = 10) {
  const out = [signerChanged(from, WALLET.attester, true), signerChanged(from + 1, WALLET.verifier, true)];
  for (let i = 1; i <= 7; i++) out.push(attested(from + i * step, `pkg-${i}`), countersigned(from + i * step + 2, `pkg-${i}`));
  out.push(signerChanged(from + 8 * step, WALLET.verifier, false));
  return out;
}

/**
 * A Soroban RPC stand-in over real HTTP, so the tests go through the official
 * SDK. It follows the public Testnet RPC's behaviour as observed: it scans a
 * limited number of ledgers per request, says how far it got in the cursor,
 * and refuses ledgers and cursors outside its window with -32600.
 *
 * @param {object} chain  { events, oldest, latest, scan, passphrase }; change it between requests to move time on
 * @param {"current" | "event-cursor" | "opaque" | "no-cursor"} chain.cursors  how pages say how far they got
 */
export async function fakeRpc(chain) {
  Object.assign(chain, { scan: 10_000, cursors: "current", passphrase: TESTNET.networkPassphrase, ...chain, requests: [] });
  const refuse = (code, message) => ({ error: { code, message } });

  function getEvents({ startLedger, filters, pagination: { limit = 100, cursor } = {} }) {
    if (cursor && startLedger) return refuse(-32602, "ledger ranges and cursor cannot both be set");
    if (limit > 10_000) return refuse(-32602, "limit must not exceed 10000");
    const outside = refuse(-32600, `startLedger must be within the ledger range: ${chain.oldest} - ${chain.latest}`);
    const id = cursor && (chain.cursors === "opaque" ? Buffer.from(cursor, "base64").toString() : cursor);
    const at = id ? parseEventId(id) : null;
    if (cursor && !at) return refuse(-32602, "invalid cursor");
    let from = at ? (at.index === END_OF_LEDGER ? at.ledger + 1 : at.ledger) : startLedger;
    if (!(at && from === chain.latest + 1) && (from < chain.oldest || from > chain.latest)) {
      if (!(chain.silentRetention && from < chain.oldest)) return outside;
      from = chain.oldest;
    }
    const end = Math.min(from + chain.scan - 1, chain.latest);
    const names = filters[0].topics.map((t) => `${t[0]} ${t.length}`);
    const found = chain.events
      .filter((e) => e.ledger >= from && e.ledger <= end && e.contractId === filters[0].contractIds[0] && names.includes(`${e.topic[0]} ${e.topic.length}`) && (!id || e.id > id))
      .sort((a, b) => a.id.localeCompare(b.id));
    const events = found.slice(0, limit);
    const reached = events.length === limit ? events.at(-1).id : formatEventId({ ledger: Math.max(end, at?.ledger ?? 0), transaction: 0xfffff, operation: 0xfff, index: END_OF_LEDGER });
    const result = { events, latestLedger: chain.latest, oldestLedger: chain.oldest, cursor: reached };
    if (chain.cursors === "opaque") result.cursor = Buffer.from(reached).toString("base64");
    if (chain.cursors === "event-cursor") result.cursor = events.at(-1)?.id ?? cursor;
    if (chain.cursors === "no-cursor") delete result.cursor;
    return { result };
  }

  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const { method, params } = JSON.parse(body);
      chain.requests.push({ method, params });
      if (chain.down > 0) {
        chain.down -= 1;
        res.writeHead(503).end("down");
        return;
      }
      const answer =
        chain.intercept?.({ method, params }) ??
        {
          getNetwork: () => ({ result: { passphrase: chain.passphrase, protocolVersion: 30 } }),
          getHealth: () => ({ result: { status: "healthy", latestLedger: chain.latest, oldestLedger: chain.oldest, ledgerRetentionWindow: 120_960 } }),
          getEvents: () => getEvents(params),
        }[method]();
      chain.after?.({ method, params });
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: 1, ...answer }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { chain, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => (server.closeAllConnections(), server.close(r))) };
}

/** An RPC, a storage file and cleanup, for one test. */
export async function setup(t, chain) {
  const dir = mkdtempSync(join(tmpdir(), "tugma-collector-"));
  const rpc = await fakeRpc(chain);
  const stores = [];
  t.after(async () => {
    // Windows won't delete a folder with an open database in it.
    for (const s of stores) s.close();
    await rpc.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const config = { rpcUrl: rpc.url, contractId: CONTRACT, networkPassphrase: TESTNET.networkPassphrase };
  const db = join(dir, "events.db");
  /** Opens the storage file, and closes it when the test ends. */
  const open = (options, path = db) => {
    const s = openStore(path, config, options);
    let closed = false;
    const store = { ...s, close: () => (closed ||= (s.close(), true)) };
    stores.push(store);
    return store;
  };
  return { dir, db, open, rpc, config };
}

export const ids = (events) => events.map((e) => e.id ?? e.event_id).sort();
export const pagesAsked = (chain) => chain.requests.filter((r) => r.method === "getEvents");
