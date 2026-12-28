// Compiled with tsc --noEmit (pnpm typecheck): the declarations must describe real usage.
import * as sdk from "@stellar/stellar-sdk";
import {
  canonicalJson,
  createChainReader,
  diffManifests,
  EXPORT_FORMAT_VERSION,
  TESTNET,
  verifyEvidence,
  verifyMany,
  verifyPackage,
  type ChainReader,
  type PackageResult,
  type PackageStatus,
} from "@tugma/verify";
import * as browser from "@tugma/verify/browser";

const chain: ChainReader = createChainReader(sdk, TESTNET);
const version: 1 = EXPORT_FORMAT_VERSION;

async function check(file: unknown): Promise<PackageStatus> {
  const result: PackageResult = await verifyPackage(file, chain);
  for (const c of result.checks) console.log(c.ok ? "ok" : "fail", c.name, c.detail);
  if (result.status === "VALID") console.log(result.attestation?.version, result.latest_version);
  return result.status;
}

async function evidence(item: unknown, pkg: unknown) {
  const r = await verifyEvidence(item, pkg, chain);
  const s: "VALID" | "TAMPERED" | "NOT_IN_PACKAGE" | "PACKAGE_NOT_VALID" | "INVALID_FILE" = r.status;
  return s;
}

async function batch() {
  const r = await verifyMany([{ name: "a.json", bundle: {} }, { name: "b.json", error: "not JSON" }], chain);
  return r.rows.map((row) => row.status);
}

const d = diffManifests({ period: ["a", "b"] }, { period: ["a", "c"] });
const text: string = canonicalJson({ b: 1, a: 2 });
const reader: ChainReader = browser.createChainReader(sdk, TESTNET);

// @ts-expect-error the browser entry has no SDK-bound testnetReader
browser.testnetReader();
// @ts-expect-error statuses are a closed set
const wrong: PackageStatus = "OK";

export { batch, check, d, evidence, reader, text, version, wrong };
