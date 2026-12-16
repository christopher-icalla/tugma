import { rpc } from "@stellar/stellar-sdk";
import { redactEndpoint } from "./config.js";
import { eventFilters } from "./decode.js";
import { IntegrityError, ProviderError } from "./errors.js";
import { parseEventId } from "./event-id.js";

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
  });

/** JSON-RPC refusals that asking again can't change: a bad request, method or parameter. */
const FINAL = new Set([-32600, -32601, -32602]);
const codeOf = (e) => (typeof e?.code === "number" ? e.code : null);
const describe = (e) => (codeOf(e) !== null ? `${e.message} (${e.code})` : (e?.message ?? String(e)));

/** The RPC understood the request and refused it. What to do depends on what was asked. */
export class RequestRefused extends ProviderError {}

/**
 * Reads one contract's events through a Soroban RPC, with the official SDK.
 * Nothing is signed or submitted, and no other server is contacted.
 *
 * @param {object} config  resolveConfig() result
 * @param {object} [options]  attempts, retryDelayMs, signal (stops waiting between attempts)
 */
export function createSource({ rpcUrl, contractId, networkPassphrase }, { attempts = 5, retryDelayMs = 500, signal } = {}) {
  const server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://"), timeout: 30_000 });
  const endpoint = redactEndpoint(rpcUrl);
  const filters = eventFilters(contractId);

  async function call(what, fn) {
    for (let i = 1; ; i++) {
      try {
        return await fn();
      } catch (e) {
        if (FINAL.has(codeOf(e))) throw new RequestRefused(`${endpoint} refused ${what}: ${describe(e)}`);
        // The error could repeat the URL, and with it an access key.
        if (i >= attempts || signal?.aborted) throw new ProviderError(`${endpoint} did not answer ${what} after ${i} attempts: ${describe(e).replaceAll(rpcUrl, endpoint)}`);
        await sleep(retryDelayMs * 2 ** (i - 1), signal);
      }
    }
  }

  return {
    endpoint,
    contractId,
    networkPassphrase,
    sleep: (ms) => sleep(ms, signal),

    /** Refuses an RPC that serves another network than the one configured. */
    async checkNetwork() {
      const network = await call("getNetwork", () => server.getNetwork());
      if (network.passphrase !== networkPassphrase) {
        throw new IntegrityError(`${endpoint} serves "${network.passphrase}", not "${networkPassphrase}".`);
      }
    },

    /** The ledgers this RPC can still serve events for. */
    async window() {
      const h = await call("getHealth", () => server.getHealth());
      return { oldest: Number(h.oldestLedger), latest: Number(h.latestLedger) };
    },

    /** One page, from a cursor or else from a ledger: never both, which RPCs refuse. */
    async page({ cursor, startLedger, limit }) {
      const res = await call("getEvents", () => server.getEvents({ filters, limit, ...(cursor ? { cursor } : { startLedger }) }));
      const latest = Number(res.latestLedger);
      if (!Number.isInteger(latest)) throw new ProviderError(`${endpoint} did not say which ledger its events reach.`);
      const events = (res.events ?? []).map((ev) => readEvent(ev, contractId, endpoint));
      return {
        events,
        // RPCs before protocol 23 give no page cursor, only each event's own.
        cursor: res.cursor || events.at(-1)?.event_id || null,
        latest,
        oldest: Number.isInteger(Number(res.oldestLedger)) && res.oldestLedger ? Number(res.oldestLedger) : null,
      };
    },
  };
}

/** The parts of an RPC event that come from the ledger, and so are the same from any RPC. */
function readEvent(ev, contractId, endpoint) {
  const at = parseEventId(ev.id);
  if (!at || at.ledger !== Number(ev.ledger)) throw new ProviderError(`${endpoint} returned event id "${ev.id}" for ledger ${ev.ledger}.`);
  if (String(ev.contractId) !== contractId) throw new ProviderError(`${endpoint} returned an event of another contract, ${ev.contractId}.`);
  if (!/^[0-9a-f]{64}$/.test(String(ev.txHash))) throw new ProviderError(`${endpoint} returned event ${ev.id} without its transaction.`);
  return {
    event_id: String(ev.id),
    ledger: Number(ev.ledger),
    ledger_closed_at: new Date(ev.ledgerClosedAt).toISOString(),
    tx_hash: String(ev.txHash),
    topics_xdr: ev.topic.map((t) => t.toXDR("base64")),
    value_xdr: ev.value.toXDR("base64"),
  };
}
