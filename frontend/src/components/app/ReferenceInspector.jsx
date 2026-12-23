import React from "react";
import { Loader2, SearchCode, X } from "lucide-react";
import { api, formatApiErrorDetail } from "@/lib/api";
import { shortDate } from "@/components/app/shared";
import ProvenanceBadge, { SOURCE_LABEL, SOURCE_MEANING } from "@/components/app/ProvenanceBadge";

const OUTCOME = {
  RECOVERED: "Recovered a missing reference",
  CONFIRMED_EXISTING: "Confirmed the recorded reference",
  ALREADY_CONFIRMED: "Already confirmed; kept",
  CANDIDATE: "Left as an unconfirmed candidate",
  CONFLICT: "Conflict; the recorded reference was kept",
  REJECTED: "Rejected",
  NO_LOCAL_VERSION: "Version not synced here",
};

/**
 * One attested version's transaction reference, opened from the attestation
 * panel: the hash, where it came from, the archive and endpoint behind it, and
 * what every import said about this version.
 */
export default function ReferenceInspector({ packageId, version, explorerTx }) {
  const [open, setOpen] = React.useState(false);
  const [data, setData] = React.useState(null);
  const [error, setError] = React.useState(null);

  const load = React.useCallback(async () => {
    setError(null);
    try {
      const { data: d } = await api.get(`/stellar/packages/${packageId}/references/${version}`);
      setData(d);
    } catch (e) {
      setError(formatApiErrorDetail(e.response?.data?.detail ?? e.message));
    }
  }, [packageId, version]);

  const toggle = () => {
    if (!open && !data) load();
    setOpen(!open);
  };

  const p = data?.provenance;
  return (
    <div className="mt-2" data-testid={`reference-inspector-${packageId}-v${version}`}>
      <button type="button" onClick={toggle} className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-widest text-sky-400 hover:text-sky-300"
        data-testid={`inspect-reference-${packageId}-v${version}`}>
        {open ? <X className="h-3 w-3" /> : <SearchCode className="h-3 w-3" />} {open ? "Close reference" : "Inspect reference"}
      </button>
      {open && (
        <div className="mt-2 rounded-md border border-slate-800 bg-slate-950/60 p-3 text-[11px] leading-relaxed">
          {error && <p className="text-rose-300">{error}</p>}
          {!data && !error && <p className="flex items-center gap-1 text-slate-500"><Loader2 className="h-3 w-3 animate-spin" /> Loading…</p>}
          {data && (
            <>
              <dl className="space-y-1.5 font-mono">
                <Row k="Version" v={`v${data.version} · ledger ${data.ledger}`} />
                <Row k="Canonical hash" v={<span className="break-all">{data.canonical_hash}</span>} />
                <Row k="Transaction" v={data.transaction_hash
                  ? <a className="break-all text-sky-400 hover:underline" href={explorerTx(data.transaction_hash)} target="_blank" rel="noreferrer">{data.transaction_hash}</a>
                  : "none recorded"} />
                <Row k="Status" v={<ProvenanceBadge provenance={p} testid={`inspector-status-${packageId}-v${version}`} />} />
                <Row k="Source" v={<span data-testid={`inspector-source-${packageId}-v${version}`}>{p.source ? SOURCE_LABEL[p.source] : "unknown"}</span>} />
                {p.confirmed_at && <Row k="Confirmed" v={shortDate(p.confirmed_at)} />}
                {p.archive?.sha256 && <Row k="Archive SHA-256" v={<span className="break-all">{p.archive.sha256}</span>} />}
                {p.archive?.event_id && <Row k="Attested event" v={p.archive.event_id} />}
                {p.archive?.corroborated_by && <Row k="Corroborated by" v={p.archive.corroborated_by} />}
                <Row k="Contract" v={<span className="break-all">{data.contract_id} · {data.network}</span>} />
              </dl>
              {p.source && <p className="mt-2 text-slate-400">{SOURCE_MEANING[p.source]}</p>}
              {p.note && <p className="mt-1 text-amber-300/90">{p.note}</p>}
              {data.history.length > 0 && (
                <div className="mt-3">
                  <p className="font-mono text-[10px] uppercase tracking-widest text-slate-500">Archive imports about this version</p>
                  <ul className="mt-1 space-y-1.5" data-testid={`inspector-history-${packageId}-v${version}`}>
                    {data.history.map((h, i) => (
                      <li key={`${h.import_id}-${i}`} className="text-slate-400">
                        <span className={h.outcome === "REJECTED" || h.outcome === "CONFLICT" ? "text-rose-300" : "text-slate-200"}>{OUTCOME[h.outcome] || h.outcome}</span>
                        {h.code ? ` (${h.code})` : ""} · {h.trusted ? "trusted capture" : "untrusted archive"} {h.archive_version ? `v${h.archive_version}` : ""} {h.archive_sha256.slice(0, 12)}…
                        {" "}· {shortDate(h.imported_at)} by {h.imported_by_name}
                        <br /><span className="text-slate-500">{h.detail}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Row({ k, v }) {
  return (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
      <dt className="text-slate-500 sm:w-32 sm:shrink-0">{k}</dt>
      <dd className="min-w-0 text-slate-200">{v}</dd>
    </div>
  );
}
