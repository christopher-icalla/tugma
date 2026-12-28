/**
 * What the page does with the files dropped on it, kept free of DOM code so
 * the same path can be run against the compatibility fixtures:
 *   - one package export: verifyPackage
 *   - an evidence record and its package: verifyEvidence
 *   - a reference archive (manifest.json and references.jsonl, plus optionally
 *     a package export for per-version provenance): verifyReferenceArchive
 *   - several package exports: verifyMany
 */
import { verifyReferenceArchive } from "../src/archive.js";
import { verifyMany } from "../src/bulk.js";
import { verifyEvidence } from "../src/evidence.js";
import { referenceProvenance } from "../src/provenance.js";
import { verifyPackage } from "../src/verify.js";

const ARCHIVE = "tugma.reference-archive";

/** Parses dropped files ({ name, text }) and says what each one is. */
export function classify(files) {
  return files.map(({ name, text }) => {
    if (name.endsWith(".jsonl")) return { name, kind: "archive-data", text };
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return { name, kind: "unreadable", error: "not valid JSON" };
    }
    if (data?.format === ARCHIVE) return { name, kind: "archive-manifest", text, data };
    if (data?.format === "tugma.evidence-item") return { name, kind: "evidence", data };
    return { name, kind: "package", data };
  });
}

/**
 * @param {object} sdk  the Stellar SDK
 * @param {{ name: string, text: string }[]} files
 * @param {object} chain  a chain reader
 * @param {{ networkPassphrase: string, trustedSha256?: string[] }} options
 * @returns {Promise<{ kind: "package" | "evidence" | "archive" | "batch", result: object } | { kind: "error", message: string }>}
 */
export async function checkFiles(sdk, files, chain, { networkPassphrase, trustedSha256 = [] }) {
  const parsed = classify(files);
  const of = (kind) => parsed.filter((f) => f.kind === kind);
  const manifest = of("archive-manifest")[0];
  const data = of("archive-data")[0];
  if (manifest || data) {
    if (!manifest || !data) return { kind: "error", message: "A reference archive needs both its manifest.json and its references.jsonl." };
    const archive = await verifyReferenceArchive(sdk, { manifest: manifest.text, data: data.text }, {
      networkPassphrase,
      contractId: chain.contractId,
      trustedSha256,
      chain,
    });
    const pkg = of("package")[0]?.data;
    const provenance = pkg && archive.status !== "INVALID" && typeof pkg.org === "string" && typeof pkg.package_id === "string"
      ? await referenceProvenance(chain, pkg.org, pkg.package_id, [archive])
      : null;
    return { kind: "archive", result: { archive, provenance } };
  }
  const evidence = of("evidence");
  const packages = of("package");
  if (evidence.length) {
    if (evidence.length !== 1 || packages.length !== 1) return { kind: "error", message: "To check an evidence record, choose it together with exactly one package export." };
    return { kind: "evidence", result: await verifyEvidence(evidence[0].data, packages[0].data, chain) };
  }
  if (parsed.length === 1) {
    if (parsed[0].kind === "unreadable") return { kind: "error", message: "The file is not valid JSON." };
    return { kind: "package", result: await verifyPackage(parsed[0].data, chain) };
  }
  const entries = parsed.map((f) => (f.kind === "unreadable" ? { name: f.name, error: f.error } : { name: f.name, bundle: f.data }));
  return { kind: "batch", result: await verifyMany(entries, chain) };
}
