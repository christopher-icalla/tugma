import React from "react";
import { Archive, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { api, formatApiErrorDetail } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/perms";
import { Card, shortDate } from "@/components/app/shared";

const TONE = {
  RECOVERED: "text-emerald-300", CONFIRMED_EXISTING: "text-emerald-300", ALREADY_CONFIRMED: "text-slate-300",
  CANDIDATE: "text-amber-300", CONFLICT: "text-rose-300", REJECTED: "text-rose-300", NO_LOCAL_VERSION: "text-slate-400",
};

/** Reads the archive's own SHA-256 in the browser, so the operator can compare it with the pinned value before sending. */
async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Archive import (Sprint 2, D2): pick a reference archive's (or event archive's)
 * manifest.json and data file. The API checks every candidate and says what
 * happened to it; only pinned archives or corroborated candidates are confirmed.
 */
export default function ReferenceImport({ onImported }) {
  const { user } = useAuth();
  const [files, setFiles] = React.useState({ manifest: null, data: null });
  const [checksum, setChecksum] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState(null);
  const [history, setHistory] = React.useState(null);

  const loadHistory = React.useCallback(async () => {
    try {
      const { data } = await api.get("/stellar/reference-imports");
      setHistory(data);
    } catch {
      setHistory({ imports: [], trusted_sha256: [] });
    }
  }, []);
  React.useEffect(() => { loadHistory(); }, [loadHistory]);

  const pick = async (key, file) => {
    const text = file ? await file.text() : null;
    setFiles((f) => ({ ...f, [key]: text }));
    if (key === "data") setChecksum(text ? await sha256Hex(text) : null);
  };

  const submit = async () => {
    setBusy(true);
    setResult(null);
    try {
      const manifest = JSON.parse(files.manifest);
      const { data } = await api.post("/stellar/reference-imports", { manifest, data: files.data });
      setResult(data);
      toast.success(data.message);
      await loadHistory();
      await onImported?.();
    } catch (e) {
      toast.error(e instanceof SyntaxError ? "manifest.json is not valid JSON." : formatApiErrorDetail(e.response?.data?.detail ?? e.message));
    } finally {
      setBusy(false);
    }
  };

  const allowed = can(user?.role, "package:attest");
  const pinned = checksum && history?.trusted_sha256?.includes(checksum);
  return (
    <Card testid="reference-import"><div className="px-6 py-5">
      <div className="flex items-center gap-2">
        <Archive className="h-4 w-4 text-sky-400" />
        <h3 className="font-mono text-xs uppercase tracking-widest text-slate-300">Archive import</h3>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-slate-400">
        Recover transaction references the RPC no longer holds from a versioned reference archive (or event archive) made with
        <code className="mx-1 text-slate-300">tugma-collect</code>. Each candidate must match the version the contract stored and its
        transaction envelope and call result. An archive whose SHA-256 is pinned on the server is a trusted capture; any other archive
        is confirmed only after the RPC or Horizon returns the same transaction. Confirmed references are never replaced.
      </p>
      {allowed ? (
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
          <label className="flex flex-col gap-1 text-[11px] text-slate-500">manifest.json
            <input type="file" accept=".json,application/json" onChange={(e) => pick("manifest", e.target.files?.[0])} data-testid="import-manifest" className="text-xs text-slate-300" />
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-slate-500">references.jsonl or events.jsonl
            <input type="file" accept=".jsonl,.json,text/plain" onChange={(e) => pick("data", e.target.files?.[0])} data-testid="import-data" className="text-xs text-slate-300" />
          </label>
          <button type="button" onClick={submit} disabled={busy || !files.manifest || !files.data} data-testid="import-submit"
            className="inline-flex items-center justify-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 font-mono text-[11px] uppercase tracking-wider text-sky-300 hover:bg-sky-500/20 disabled:opacity-40">
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} Import
          </button>
        </div>
      ) : (
        <p className="mt-3 text-[11px] text-slate-500">Importing needs the package:attest permission. Reviewers can inspect each reference and the imports below.</p>
      )}
      {checksum && (
        <p className="mt-2 break-all font-mono text-[10px] text-slate-500" data-testid="import-checksum">
          SHA-256 {checksum} · {pinned ? <span className="text-emerald-300">pinned: trusted capture</span> : <span className="text-amber-300">not pinned: candidates need corroboration</span>}
        </p>
      )}

      {result && (
        <div className="mt-4" data-testid="import-result">
          <p className="text-xs text-slate-200">{result.message}</p>
          <ul className="mt-2 space-y-1 font-mono text-[11px]">
            {result.results.map((r, i) => (
              <li key={i} className="text-slate-400" data-testid="import-result-row" data-outcome={r.outcome}>
                <span className={TONE[r.outcome] || "text-slate-300"}>{r.outcome}</span>{r.code ? ` ${r.code}` : ""} · {r.package_id ?? "?"} v{r.version ?? "?"}
                {r.transaction_hash ? ` · ${r.transaction_hash.slice(0, 16)}…` : ""}
                <br /><span className="text-slate-500">{r.detail}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {history?.imports?.length > 0 && (
        <details className="mt-4" data-testid="import-history">
          <summary className="cursor-pointer font-mono text-[10px] uppercase tracking-widest text-slate-500">Earlier imports ({history.imports.length})</summary>
          <ul className="mt-2 space-y-1 font-mono text-[11px] text-slate-400">
            {history.imports.map((imp) => (
              <li key={imp.id}>
                {shortDate(imp.created_at)} · {imp.imported_by_name} · {imp.archive_format.replace("tugma.", "")} {imp.archive_version ? `v${imp.archive_version}` : ""}
                {" "}· {imp.trusted ? "trusted" : "untrusted"} · {imp.archive_sha256.slice(0, 12)}… ·{" "}
                {Object.entries(imp.summary || {}).map(([k, n]) => `${n} ${k.toLowerCase().replaceAll("_", " ")}`).join(", ")}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div></Card>
  );
}
