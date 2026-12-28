/** Runs one fixture through the library API, in Node.js or a browser. */
import { verifyEvidence } from "../../src/evidence.js";
import { verifyReferenceArchive } from "../../src/archive.js";
import { referenceProvenance } from "../../src/provenance.js";
import { verifyPackage } from "../../src/verify.js";
import { fixtureChain } from "./fixture-chain.js";

export async function runLibrary(sdk, fixture) {
  const chain = fixtureChain(sdk, fixture.chain);
  const input = fixture.input;
  if (fixture.kind === "evidence") return verifyEvidence(input.evidence, input.package, chain);
  if (fixture.kind === "provenance") {
    const archive = await verifyReferenceArchive(sdk, input.archive, {
      networkPassphrase: chain.networkPassphrase,
      contractId: chain.contractId,
      trustedSha256: input.trusted_sha256 ?? [],
      chain,
    });
    const provenance = await referenceProvenance(chain, input.package.org, input.package.package_id, [archive]);
    return { archive, provenance };
  }
  return verifyPackage(input.package, chain);
}
