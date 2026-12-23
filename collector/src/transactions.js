import { redactEndpoint } from "./config.js";
import { ProviderError } from "./errors.js";

/** Public Horizon for Testnet. Unlike RPC, it keeps transactions past 7 days. */
export const TESTNET_HORIZON = "https://horizon-testnet.stellar.org";

const HEX64 = /^[0-9a-f]{64}$/;

async function getJson(url, init, timeoutMs) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}

/**
 * A transaction's envelope and result from a Soroban RPC (getTransaction).
 * Null when the RPC doesn't hold it, which past its retention window is normal.
 */
export async function fromRpc(rpcUrl, hash, { timeoutMs = 20_000 } = {}) {
  const endpoint = redactEndpoint(rpcUrl);
  let r;
  try {
    r = await getJson(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTransaction", params: { hash } }),
    }, timeoutMs);
  } catch (e) {
    throw new ProviderError(`${endpoint} did not answer getTransaction: ${e.message}`);
  }
  const t = r.body?.result;
  if (!t) throw new ProviderError(`${endpoint} refused getTransaction: ${r.body?.error?.message ?? `HTTP ${r.status}`}`);
  if (t.status === "NOT_FOUND") return null;
  return {
    envelope_xdr: t.envelopeXdr,
    result_xdr: t.resultXdr,
    successful: t.status === "SUCCESS",
    ledger: Number(t.ledger),
    endpoint,
    via: "rpc",
  };
}

/** The same from Horizon (GET /transactions/:hash). Null on 404. */
export async function fromHorizon(horizonUrl, hash, { timeoutMs = 20_000 } = {}) {
  const endpoint = redactEndpoint(horizonUrl);
  let r;
  try {
    r = await getJson(new URL(`transactions/${hash}`, horizonUrl.endsWith("/") ? horizonUrl : `${horizonUrl}/`), { headers: { accept: "application/json" } }, timeoutMs);
  } catch (e) {
    throw new ProviderError(`${endpoint} did not answer for transaction ${hash}: ${e.message}`);
  }
  if (r.status === 404) return null;
  if (r.status !== 200 || !r.body) throw new ProviderError(`${endpoint} answered HTTP ${r.status} for transaction ${hash}`);
  return {
    envelope_xdr: r.body.envelope_xdr,
    result_xdr: r.body.result_xdr,
    successful: r.body.successful === true,
    ledger: Number(r.body.ledger),
    endpoint,
    via: "horizon",
  };
}

/**
 * Looks a transaction up in each configured endpoint in turn: the RPC first,
 * then Horizon. Returns the first answer, or null when none holds it. An
 * endpoint that fails is noted and the next one is tried.
 *
 * @returns {Promise<{ transaction: object | null, tried: { endpoint: string, outcome: string }[] }>}
 */
export async function fetchTransaction(hash, { rpcUrl, horizonUrl }, options = {}) {
  if (!HEX64.test(hash ?? "")) throw new ProviderError(`"${hash}" is not a transaction hash.`);
  const tried = [];
  const lookups = [rpcUrl && [rpcUrl, fromRpc], horizonUrl && [horizonUrl, fromHorizon]].filter(Boolean);
  for (const [url, look] of lookups) {
    try {
      const transaction = await look(url, hash, options);
      tried.push({ endpoint: redactEndpoint(url), outcome: transaction ? "found" : "not held" });
      if (transaction) return { transaction, tried };
    } catch (e) {
      tried.push({ endpoint: redactEndpoint(url), outcome: `failed: ${e.message}` });
    }
  }
  return { transaction: null, tried };
}
