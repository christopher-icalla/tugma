import { canonicalJson, sha256 } from "../src/canonical.js";

/**
 * Evidence packages in TUGMA's export format (format_version 1), with made-up
 * contents: no real organization, payment or person is behind any id. The
 * same run name always gives the same packages.
 */
export function syntheticPackage({ org, day, run, contractId, networkPassphrase, revision = 1 }) {
  const id = (kind, n, length = 10) => sha256(`${run}/${day}/${kind}/${n}`).slice(0, length);
  const list = (n, make) => Array.from({ length: n }, (_, i) => make(i + 1)).sort();
  const transactions = list(6, (n) => `TX-SYN-${id("transaction", n, 6).toUpperCase()}`);
  const manifest = {
    counts: { controls: 5, evidence: revision, exceptions: 2, completeness: 50 * revision, transactions: transactions.length },
    period: [day, day],
    controls: list(5, (n) => `CTRL-00${n}`),
    // A second revision adds the evidence that was still missing, as a real re-attestation would.
    evidence: list(revision, (n) => `evd-${id("evidence", n)}:${sha256(`${run}/${day}/evidence-content/${n}`)}`),
    test_runs: list(5, (n) => `run-${id("run", n, 12)}`),
    exceptions: transactions.slice(0, 2).map((t) => `EXC-CTRL-005-${t}`),
    remediations: list(2, (n) => `rem-${id("remediation", n, 12)}`),
    requirements: list(3, (n) => `req-synthetic-${n}`),
    transactions,
    regulatory_sources: ["src-synthetic"],
  };
  const canonical = canonicalJson(manifest);
  return {
    format: "tugma.evidence-package",
    format_version: 1,
    package_id: `pkg-${day}-${day}`,
    period_start: day,
    period_end: day,
    org,
    canonical_hash: sha256(canonical),
    hash_algorithm: "sha256",
    canonicalization: "json-sorted-keys-compact-utf8",
    network: { name: "TESTNET", passphrase: networkPassphrase, contract_id: contractId },
    manifest,
    canonical_manifest: canonical,
  };
}
