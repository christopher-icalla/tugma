import React from "react";
import { CircleCheck, CircleHelp, CircleDashed } from "lucide-react";

// Reference provenance of one attested version (see backend/src/stellar/reference-provenance.ts):
// whether its transaction hash is confirmed, an unconfirmed candidate, or missing.
export const PROVENANCE = {
  CONFIRMED: {
    label: "Confirmed",
    icon: CircleCheck,
    tone: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
    meaning: "The transaction hash was confirmed against the Stellar network.",
  },
  UNCONFIRMED: {
    label: "Unconfirmed candidate",
    icon: CircleHelp,
    tone: "border-amber-500/30 bg-amber-500/10 text-amber-300",
    meaning: "A transaction hash is recorded, but nothing has confirmed it against the network yet.",
  },
  GAP: {
    label: "Coverage gap",
    icon: CircleDashed,
    tone: "border-slate-500/40 bg-slate-500/10 text-slate-300",
    meaning: "The version is on-chain, but its transaction hash could not be found. The ledger still locates it.",
  },
};

export const SOURCE_LABEL = {
  SUBMISSION: "submitted through TUGMA",
  RPC_EVENT: "matched to the Attested event (retained RPC events)",
  TRUSTED_CAPTURE: "trusted local capture",
  CORROBORATED_IMPORT: "corroborated import",
  IMPORT: "imported candidate, not corroborated",
};

/** What each source means, for the legend and the reference inspector. */
export const SOURCE_MEANING = {
  SUBMISSION: "The network accepted the exact envelope TUGMA prepared and returned this hash.",
  RPC_EVENT: "The Attested event at the ledger the contract stored, read from the RPC while it still held it, names the same organization, package, version and hash.",
  TRUSTED_CAPTURE: "From an archive whose SHA-256 the operator pinned as their own capture. Its envelope hashes to this transaction, and its call result commits to this version and Attested event.",
  CORROBORATED_IMPORT: "From an archive nobody pinned. A configured RPC or Horizon endpoint returned the same transaction, and it passed the same checks.",
  IMPORT: "From an archive nobody pinned, and no configured endpoint has returned the transaction yet. Not confirmed.",
};

/** The archive behind an imported reference, in one line. */
export function archiveLine(provenance) {
  const a = provenance?.archive;
  if (!a) return null;
  return [a.sha256 ? `archive ${a.sha256.slice(0, 12)}…` : null, a.corroborated_by ? `corroborated by ${a.corroborated_by}` : null].filter(Boolean).join(", ");
}

/** A compact badge; hovering shows why. */
export default function ProvenanceBadge({ provenance, testid }) {
  if (!provenance) return null;
  const p = PROVENANCE[provenance.status];
  if (!p) return null;
  const Icon = p.icon;
  const why = [provenance.source ? `Source: ${SOURCE_LABEL[provenance.source]}.` : null, archiveLine(provenance), provenance.note || p.meaning].filter(Boolean).join(" ");
  return (
    <span title={why} data-testid={testid} data-status={provenance.status} data-source={provenance.source || undefined}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider ${p.tone}`}>
      <Icon className="h-3 w-3" aria-hidden="true" /> {p.label}
    </span>
  );
}

/** One line under the badge explaining it in words, for print and screen readers. */
export function ProvenanceNote({ provenance }) {
  if (!provenance) return null;
  const p = PROVENANCE[provenance.status];
  if (!p) return null;
  const archive = archiveLine(provenance);
  const source = provenance.source ? ` (${SOURCE_LABEL[provenance.source]}${archive ? `; ${archive}` : ""})` : "";
  return <p className="mt-1 text-[11px] leading-relaxed text-slate-500">{provenance.status === "CONFIRMED" ? `${p.meaning}${source}` : provenance.note || p.meaning}</p>;
}

/** The three states, for reviewers who have not seen them before. */
export function ProvenanceLegend() {
  return (
    <details className="mt-3" data-testid="provenance-legend">
      <summary className="cursor-pointer font-mono text-[10px] uppercase tracking-widest text-slate-500 hover:text-slate-300">What the reference badges mean</summary>
      <ul className="mt-2 space-y-2">
        {Object.entries(PROVENANCE).map(([status, p]) => (
          <li key={status} className="flex flex-col gap-1 sm:flex-row sm:items-start sm:gap-3">
            <span className="sm:w-44 sm:shrink-0"><ProvenanceBadge provenance={{ status }} /></span>
            <span className="text-[11px] leading-relaxed text-slate-400">{p.meaning}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 font-mono text-[10px] uppercase tracking-widest text-slate-500">Where a confirmed reference came from</p>
      <ul className="mt-1 space-y-1">
        {["SUBMISSION", "RPC_EVENT", "TRUSTED_CAPTURE", "CORROBORATED_IMPORT"].map((s) => (
          <li key={s} className="text-[11px] leading-relaxed text-slate-400"><span className="text-slate-200">{SOURCE_LABEL[s]}</span>: {SOURCE_MEANING[s]}</li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
        An imported candidate stays unconfirmed until it is corroborated. The badge is about the transaction reference only. The hash, version and signers are always read from the contract,
        and a match proves the package's integrity, not that its contents are true.
      </p>
    </details>
  );
}
