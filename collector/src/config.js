import { StrKey } from "@stellar/stellar-sdk";
import { ConfigError } from "./errors.js";

/** TUGMA's public Testnet deployment, the default target. Same values as verifier/src/network.js. */
export const TESTNET = Object.freeze({
  rpcUrl: "https://soroban-testnet.stellar.org",
  contractId: "CC734HZAIWGKKFFD5CZNY73EC3YJJZYDK6IJQQLCZUOSD34U3SY33ZTH",
  networkPassphrase: "Test SDF Network ; September 2015",
});

/** The only environment variables this program reads. None of them is a TUGMA credential. */
export const ENV = Object.freeze({
  rpcUrl: "COLLECTOR_RPC_URL",
  contractId: "COLLECTOR_CONTRACT_ID",
  networkPassphrase: "COLLECTOR_NETWORK_PASSPHRASE",
  db: "COLLECTOR_DB",
  horizonUrl: "COLLECTOR_HORIZON_URL",
  trustedSha256: "COLLECTOR_TRUSTED_SHA256",
});

/** Public Horizon for Testnet: corroborates imported references after RPC retention. */
export const TESTNET_HORIZON = "https://horizon-testnet.stellar.org";

/** More than an RPC accepts in one page is refused by it; the public Testnet RPC allows 10,000. */
export const MAX_PAGE_LIMIT = 10_000;

/** Settings from options first, then the environment, then the public Testnet deployment. */
export function resolveConfig(options = {}, env = process.env) {
  const pick = (key, fallback) => options[key] ?? (env[ENV[key]] || undefined) ?? fallback;
  const config = {
    rpcUrl: pick("rpcUrl", TESTNET.rpcUrl),
    contractId: pick("contractId", TESTNET.contractId),
    networkPassphrase: pick("networkPassphrase", TESTNET.networkPassphrase),
    db: pick("db", "tugma-events.db"),
    pageLimit: options.pageLimit ?? 100,
    // "off" leaves Horizon out: corroboration then uses the RPC alone.
    horizonUrl: pick("horizonUrl", TESTNET_HORIZON),
    // SHA-256 checksums of archives the operator trusts as their own capture.
    trustedSha256: [options.trustedSha256 ?? [], env[ENV.trustedSha256] ?? ""].flat().join(","),
  };
  if (config.horizonUrl === "off") config.horizonUrl = null;
  if (config.horizonUrl && (!URL.canParse(config.horizonUrl) || !/^https?:$/.test(new URL(config.horizonUrl).protocol))) {
    throw new ConfigError(`The Horizon URL must be an http(s) address or "off", got "${redactEndpoint(config.horizonUrl)}".`);
  }
  if (!URL.canParse(config.rpcUrl) || !/^https?:$/.test(new URL(config.rpcUrl).protocol)) {
    throw new ConfigError(`The RPC URL must be an http(s) address, got "${redactEndpoint(config.rpcUrl)}".`);
  }
  if (!StrKey.isValidContract(config.contractId)) throw new ConfigError(`"${config.contractId}" is not a contract id (C…).`);
  if (!Number.isInteger(config.pageLimit) || config.pageLimit < 1 || config.pageLimit > MAX_PAGE_LIMIT) {
    throw new ConfigError(`The page limit must be a whole number from 1 to ${MAX_PAGE_LIMIT}.`);
  }
  return config;
}

/**
 * An endpoint as it may be published. Hosted RPCs often carry an access key in
 * the path, the query or the user part, so only the origin is kept, and a
 * marker says when something was left out.
 */
export function redactEndpoint(url) {
  if (!URL.canParse(url)) return "(invalid URL)";
  const u = new URL(url);
  const hidden = u.username || u.password || u.search || u.pathname.replace(/\/+$/, "");
  return hidden ? `${u.origin}/[redacted]` : u.origin;
}
