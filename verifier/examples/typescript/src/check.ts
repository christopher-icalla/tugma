/**
 * Checking TUGMA exports from TypeScript with the released @tugma/verify.
 *
 *   node dist/check.js package <package.json>                         checks against TUGMA's Testnet contract
 *   node dist/check.js archive <folder> <contract-id> [<sha256>]       checks a reference archive offline
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as sdk from "@stellar/stellar-sdk";
import {
  TESTNET,
  testnetReader,
  verifyPackage,
  verifyReferenceArchive,
  type ArchiveResult,
  type PackageResult,
} from "@tugma/verify";

async function checkPackage(file: string): Promise<number> {
  const bundle: unknown = JSON.parse(await readFile(file, "utf8"));
  const result: PackageResult = await verifyPackage(bundle, testnetReader());
  console.log(result.status);
  for (const c of result.checks) console.log(`  ${c.ok ? "ok  " : "FAIL"} ${c.name}: ${c.detail}`);
  if (result.status === "VALID" && result.attestation) {
    console.log(`  version ${result.attestation.version} of ${result.latest_version}, ledger ${result.attestation.attested_ledger}`);
  }
  console.log(result.limitation);
  return result.valid ? 0 : 1;
}

async function checkArchive(folder: string, contractId: string, pinned?: string): Promise<number> {
  const archive: ArchiveResult = await verifyReferenceArchive(
    sdk,
    { manifest: await readFile(join(folder, "manifest.json"), "utf8"), data: await readFile(join(folder, "references.jsonl"), "utf8") },
    { networkPassphrase: TESTNET.networkPassphrase, contractId, trustedSha256: pinned ? [pinned] : [] },
  );
  console.log(`${archive.status} ${archive.sha256}`);
  for (const r of archive.references) {
    const p = r.provenance;
    console.log(`  ${p.status.padEnd(11)} ${r.package_id} v${r.version} tx ${r.transaction_hash}${p.source ? ` (${p.source})` : ""}`);
  }
  return archive.status === "TRUSTED" ? 0 : 1;
}

const [mode, path, contract, pin] = process.argv.slice(2);
const code =
  mode === "package" && path ? await checkPackage(path)
  : mode === "archive" && path && contract ? await checkArchive(path, contract, pin)
  : (console.error("usage: check package <file> | check archive <folder> <contract-id> [<sha256>]"), 2);
process.exit(code);
