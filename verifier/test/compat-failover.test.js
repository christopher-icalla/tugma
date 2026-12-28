import { test } from "node:test";
import assert from "node:assert/strict";
import * as sdk from "@stellar/stellar-sdk";
import { createChainReader } from "../src/chain.js";
import { verifyEvidence } from "../src/evidence.js";
import { verifyReferenceArchive } from "../src/archive.js";
import { referenceProvenance } from "../src/provenance.js";
import { verifyPackage } from "../src/verify.js";
import { FIXTURES } from "./compat/load.js";
import { expectedVerdict, verdict } from "./compat/verdict.js";

/** The contract's Attestation struct, as simulateTransaction returns it. */
function attestationScVal(a) {
  const entry = (k, v) => new sdk.xdr.ScMapEntry({ key: sdk.xdr.ScVal.scvSymbol(k), val: v });
  const secs = (iso) => sdk.nativeToScVal(iso ? Math.floor(Date.parse(iso) / 1000) : 0, { type: "u64" });
  return sdk.xdr.ScVal.scvMap([
    entry("attested_at", secs(a.attested_at)),
    entry("attested_ledger", sdk.nativeToScVal(a.attested_ledger, { type: "u32" })),
    entry("attester", new sdk.Address(a.attester).toScVal()),
    entry("hash", sdk.xdr.ScVal.scvBytes(Buffer.from(a.hash, "hex"))),
    entry("org", sdk.nativeToScVal(a.org, { type: "string" })),
    entry("package_id", sdk.nativeToScVal(a.package_id, { type: "string" })),
    entry("period_end", sdk.nativeToScVal(a.period_end, { type: "string" })),
    entry("period_start", sdk.nativeToScVal(a.period_start, { type: "string" })),
    entry("verified_at", a.verified_at ? secs(a.verified_at) : sdk.xdr.ScVal.scvVoid()),
    entry("verifier", a.verifier ? new sdk.Address(a.verifier).toScVal() : sdk.xdr.ScVal.scvVoid()),
    entry("version", sdk.nativeToScVal(a.version, { type: "u32" })),
  ]);
}

/** A Soroban RPC stand-in that answers the contract's read calls from a fixture's chain state. */
function contractRpc(chain) {
  const rows = chain.attestations ?? [];
  const signers = new Set(chain.signers ?? []);
  const ok = (v) => ({ result: { retval: v } });
  const notFound = { error: "HostError: Error(Contract, #3)" };
  return {
    async simulateTransaction(tx) {
      const call = tx.operations[0].func.invokeContract;
      const args = call.args.map((x) => sdk.scValToNative(x));
      switch (String(call.functionName)) {
        case "verify": {
          const hex = Buffer.from(args[0]).toString("hex");
          const a = rows.find((r) => r.hash === hex);
          return a ? ok(attestationScVal(a)) : notFound;
        }
        case "version_count":
          return ok(sdk.nativeToScVal(rows.filter((r) => r.org === args[0] && r.package_id === args[1]).length, { type: "u32" }));
        case "get": {
          const a = rows.find((r) => r.org === args[0] && r.package_id === args[1] && r.version === Number(args[2]));
          return a ? ok(attestationScVal(a)) : notFound;
        }
        case "is_signer":
          return ok(sdk.xdr.ScVal.scvBool(signers.has(`${args[0]}|${args[1]}`)));
        default:
          throw new Error(`unexpected call ${call.functionName}`);
      }
    },
  };
}

const unreachable = { calls: 0, async simulateTransaction() { this.calls += 1; throw new Error("fetch failed: ECONNREFUSED"); } };

for (const fixture of FIXTURES) {
  test(`failover, first endpoint down: ${fixture.id}`, async () => {
    const chain = createChainReader(
      sdk,
      { rpcUrls: ["https://down.invalid", "https://up.invalid"], contractId: fixture.chain.contract_id, networkPassphrase: sdk.Networks.TESTNET },
      [unreachable, contractRpc(fixture.chain)],
    );
    const i = fixture.input;
    let result;
    if (fixture.kind === "evidence") result = await verifyEvidence(i.evidence, i.package, chain);
    else if (fixture.kind === "provenance") {
      const archive = await verifyReferenceArchive(sdk, i.archive, { networkPassphrase: sdk.Networks.TESTNET, contractId: fixture.chain.contract_id, trustedSha256: i.trusted_sha256, chain });
      result = { archive, provenance: await referenceProvenance(chain, i.package.org, i.package.package_id, [archive]) };
    } else result = await verifyPackage(i.package, chain);
    assert.deepEqual(verdict(fixture, result), expectedVerdict(fixture));
    // Files refused before any lookup (malformed, or a record changed after export) never reach the network.
    assert.ok([null, "https://up.invalid"].includes(chain.rpcEndpoint), String(chain.rpcEndpoint));
  });
}
