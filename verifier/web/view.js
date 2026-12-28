/**
 * Turns a verifyPackage() result into plain rows for the page. Kept free of
 * DOM code so it can be tested in Node; app.js renders the rows with
 * textContent only, so nothing from the file is ever parsed as HTML.
 */
import { describeRow } from "../src/bulk.js";

const HEADLINE = {
  VALID: ["VALID", "This package is the one attested on Stellar."],
  TAMPERED: ["NOT VALID: TAMPERED", "The package was changed after it was exported."],
  NOT_ATTESTED: ["NOT VALID: NOT ATTESTED", "No attestation on Stellar matches this package."],
  MISMATCH: ["NOT VALID: MISMATCH", "The matching attestation is for a different package, organization or period."],
  BAD_SIGNATURE: ["NOT VALID: BAD SIGNATURE", "The file's export signature does not match this package or signer."],
  INVALID_FILE: ["NOT VALID", "This is not a TUGMA evidence-package export."],
};

/** A `?hash=` from a QR code or link: 64 hex characters, else null. */
export function expectedHashFrom(search) {
  const h = new URLSearchParams(search).get("hash")?.trim().toLowerCase() ?? "";
  return /^[0-9a-f]{64}$/.test(h) ? h : null;
}

export function viewModel(result, explorerUrl = "https://stellar.expert/explorer/testnet", expectedHash = null) {
  let [title, summary] = HEADLINE[result.status];
  let valid = result.valid;
  const a = result.attestation;
  const details = [];
  const checks = result.checks.map((c) => ({ ok: c.ok, text: `${c.name}: ${c.detail}` }));
  if (expectedHash) {
    const same = result.recomputed_hash === expectedHash;
    checks.push({ ok: same, text: `Hash from the link: ${same ? "matches this file" : `the link is for ${expectedHash}, not this file`}` });
    if (!same) {
      valid = false;
      title = "NOT THE LINKED PACKAGE";
      summary = "This file is not the package the link or QR code refers to.";
    }
  }
  if (result.recomputed_hash) details.push(["Recomputed SHA-256", result.recomputed_hash]);
  if (a && result.status === "VALID") {
    details.push(
      ["Package", `${a.package_id} (version ${a.version} of ${result.latest_version})`],
      ["Period", `${a.period_start} to ${a.period_end}`],
      ["Organization (on-chain id)", a.org],
      ["Attested", `${a.attested_at}, ledger ${a.attested_ledger}`],
      ["Attester", a.attester],
      ["Countersigned", a.verifier ? `${a.verified_at} by ${a.verifier}` : result.multisig?.ok ? "Not needed: two-party attestation" : "No"],
      ["Exported by", result.signature ? `${result.signature.signer} at ${result.signature.exported_at}` : "Unsigned file"],
    );
  }
  details.push(["Contract", result.contract_id]);
  const versions = (result.history?.versions ?? []).map((v) => ({
    current: v.matches_file,
    text: `v${v.version} · ${v.attested_at} · ${v.countersigned ? "countersigned" : "not countersigned"}${v.matches_file ? " · this file" : ""}`,
    hash: v.hash,
  }));
  return {
    valid,
    title,
    summary,
    checks,
    details,
    signers: signersViewModel(result.multisig, explorerUrl),
    versions,
    versionsOmitted: result.history?.omitted ?? 0,
    warnings: result.warnings,
    limitation: result.limitation,
    contractLink: `${explorerUrl}/contract/${encodeURIComponent(result.contract_id)}`,
  };
}

/**
 * The signers of a two-party attestation (checkAttestationSigners() result),
 * or null for an ordinary single-wallet attestation.
 */
export function signersViewModel(m, explorerUrl = "https://stellar.expert/explorer/testnet") {
  if (!m) return null;
  if (!m.thresholds) return { ok: false, title: "Two-party attestation", verdict: m.problems.join("; "), rows: [], account: m.account_id ?? null, txLink: null };
  const t = m.thresholds;
  return {
    ok: m.ok,
    title: `Attestation signers · multisig account, thresholds low ${t.low} / medium ${t.med} / high ${t.high}`,
    account: m.account_id,
    rows: m.signers.map((s) => ({ ok: s.signed, text: `${s.label} · weight ${s.weight} · ${s.signed ? "signature verified" : "no valid signature"}`, key: s.key })),
    verdict: m.ok
      ? `Both signers were required: no single key reaches the threshold of ${m.required_weight}, and the verified signatures weigh ${m.signed_weight}.`
      : `${m.status === "INSUFFICIENT" ? "Insufficient signatures" : m.status}: ${m.problems.join("; ")}.`,
    note: m.note,
    txLink: m.transaction ? `${explorerUrl}/tx/${encodeURIComponent(m.transaction.hash)}` : null,
  };
}

/**
 * Rows for checking several files at once (verifyMany() result). Each row
 * carries the full view model of its file so the page can expand it.
 */
export function batchViewModel(batch, explorerUrl) {
  const rows = batch.rows.map((r) => {
    const vm = r.result ? viewModel(r.result, explorerUrl) : null;
    return {
      name: r.name,
      valid: r.valid,
      title: vm ? vm.title : "NOT VALID: INVALID FILE",
      line: describeRow(r),
      vm,
    };
  });
  return {
    valid: batch.all_valid,
    title: batch.all_valid ? `ALL ${batch.total} VALID` : `${batch.valid} OF ${batch.total} VALID`,
    summary: batch.all_valid
      ? "Every file is a package attested on Stellar."
      : `${batch.total - batch.valid} file(s) did not verify. Open a row for its checks.`,
    rows,
  };
}

const EVIDENCE_HEADLINE = {
  VALID: ["VALID", "This evidence record is listed in the package, and the package is the one attested on Stellar."],
  TAMPERED: ["NOT VALID: TAMPERED", "The evidence record was changed after it was exported."],
  NOT_IN_PACKAGE: ["NOT VALID: NOT IN PACKAGE", "The package does not list this evidence record."],
  PACKAGE_NOT_VALID: ["NOT VALID: PACKAGE NOT VALID", "The record is listed, but the package fails verification."],
  INVALID_FILE: ["NOT VALID", "This is not a TUGMA evidence-record export."],
};

/** Rows for a verifyEvidence() result. */
export function evidenceViewModel(result) {
  const [title, summary] = EVIDENCE_HEADLINE[result.status];
  return {
    status: result.status,
    valid: result.valid,
    title,
    summary,
    checks: result.checks.map((c) => ({ ok: c.ok, text: `${c.name}: ${c.detail}` })),
    details: [["Evidence id", result.evidence_id ?? ""], ["Manifest entry", result.manifest_entry ?? ""]].filter(([, v]) => v),
    package: result.package ? viewModel(result.package) : null,
  };
}

const ARCHIVE_HEADLINE = {
  TRUSTED: ["TRUSTED ARCHIVE", "Its SHA-256 is one you pinned, so its checked references are confirmed."],
  UNTRUSTED: ["UNTRUSTED ARCHIVE", "Its SHA-256 is not pinned: its references are only unconfirmed candidates."],
  INVALID: ["INVALID ARCHIVE", "The archive fails an integrity check."],
};
const SOURCE = { TRUSTED_CAPTURE: "trusted capture", CORROBORATED_IMPORT: "corroborated by the network", IMPORT: "imported candidate" };

/** Rows for a reference archive check, with per-version provenance when a package was given. */
export function archiveViewModel({ archive, provenance }) {
  const [title, summary] = ARCHIVE_HEADLINE[archive.status];
  return {
    status: archive.status,
    valid: archive.status === "TRUSTED",
    title,
    summary,
    sha256: archive.sha256,
    checks: archive.checks.map((c) => ({ ok: c.ok, text: `${c.name}: ${c.detail}` })),
    references: archive.references.map((r) => ({
      status: r.provenance.status,
      text: `${r.package_id} v${r.version}, ledger ${r.ledger}: ${r.provenance.source ? SOURCE[r.provenance.source] : r.provenance.note}`,
      hash: r.transaction_hash,
    })),
    versions: (provenance?.versions ?? []).map((v) => ({
      status: v.provenance.status,
      text: `v${v.version}, ledger ${v.ledger}: ${v.provenance.status === "GAP" ? v.provenance.note : SOURCE[v.provenance.source]}`,
      hash: v.provenance.transaction_hash ?? "",
    })),
    counts: archive.counts,
    summaryCounts: provenance?.summary ?? null,
  };
}
