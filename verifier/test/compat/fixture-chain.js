/**
 * A chain reader built from a compatibility fixture's "chain" section, so the
 * library, the CLI and the browser page check the same fixture against the
 * same contract state with no network. Plain JavaScript with the SDK passed
 * in: it runs in Node.js and in the browser harness.
 */
export function fixtureChain(sdk, chain) {
  const rows = chain.attestations ?? [];
  const signers = new Set(chain.signers ?? []);
  return {
    contractId: chain.contract_id,
    networkPassphrase: "Test SDF Network ; September 2015",
    async verify(hash) {
      return rows.find((r) => r.hash === hash) ?? null;
    },
    async versionCount(org, packageId) {
      return rows.filter((r) => r.org === org && r.package_id === packageId).length;
    },
    async get(org, packageId, version) {
      return rows.find((r) => r.org === org && r.package_id === packageId && r.version === version) ?? null;
    },
    async isSigner(org, address) {
      return signers.has(`${org}|${address}`);
    },
    verifySignedMessage(address, message, signatureB64) {
      try {
        const sig = Uint8Array.from(globalThis.atob(signatureB64), (c) => c.charCodeAt(0));
        return sdk.Keypair.fromPublicKey(address).verifyMessage(message, sig);
      } catch {
        return false;
      }
    },
  };
}
