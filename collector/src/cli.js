import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { exportArchive } from "./archive.js";
import { catchUp, poll, replay } from "./collect.js";
import { resolveConfig } from "./config.js";
import { ConfigError, EXIT, exitCodeFor } from "./errors.js";
import { contentHash, toRecord } from "./record.js";
import { createSource } from "./rpc.js";
import { openStore } from "./store.js";
import { verifyArchive } from "./verify-archive.js";
import { archiveOrigin, lookupReference, parsePins, storeOrigin } from "./lookup.js";
import { buildReferences, exportReferences, readImport, verifyReferenceArchive } from "./reference-archive.js";
import { sha256 } from "./canonical.js";

const USAGE = `tugma-collect: collects the TUGMA attestation contract's public events from Stellar Testnet.

  tugma-collect catch-up [--from-ledger N]         read everything up to the latest ledger, then stop
  tugma-collect poll [--from-ledger N] [--interval S]   the same, then keep looking every S seconds (5)
  tugma-collect replay --from-ledger N [--to-ledger M]  read a range again: checks it, adds what is missing
  tugma-collect status                             what is stored, what it covers and what is missing
  tugma-collect export --out DIR --archive-version 1.0.0 [--notes TEXT]   publish an archive
  tugma-collect verify DIR                         check an archive, offline
  tugma-collect references --out DIR --archive-version 1.0.0 [--from-archive DIR] [--notes TEXT]
                                                   add each Attested event's transaction and publish a reference archive
  tugma-collect verify-references DIR              check a reference archive, offline
  tugma-collect lookup --org O --package P --version N --hash H --ledger L [--recorded TX]
                       [--archive DIR]... [--trust-sha256 SHA]...   find and confirm one version's transaction

Settings, each also read from the environment:
  --contract C…       COLLECTOR_CONTRACT_ID         contract to collect (default: TUGMA's public one)
  --rpc URL           COLLECTOR_RPC_URL             Soroban RPC (default: https://soroban-testnet.stellar.org)
  --passphrase TEXT   COLLECTOR_NETWORK_PASSPHRASE  network (default: Testnet)
  --db FILE           COLLECTOR_DB                  storage file (default: tugma-events.db)
  --horizon URL       COLLECTOR_HORIZON_URL         Horizon for transactions past RPC retention, or "off"
  --trust-sha256 SHA  COLLECTOR_TRUSTED_SHA256      archive checksums you pinned as your own capture
  --page-limit N      events per page (default 100)
  --json              one JSON object per line, for other programs

No TUGMA account, key or server is used.

lookup trusts your own --db store and archives whose SHA-256 you pinned. Any other archive is
only a candidate until the RPC or Horizon returns the same transaction and it passes every check.

Exit codes: 0 done, 1 wrong usage, 2 done but ledgers are missing (lookup: not confirmed),
3 the RPC failed, 4 the data contradicts itself (lookup: a conflict).`;

const OPTIONS = {
  contract: { type: "string" },
  rpc: { type: "string" },
  passphrase: { type: "string" },
  db: { type: "string" },
  "page-limit": { type: "string" },
  "from-ledger": { type: "string" },
  "to-ledger": { type: "string" },
  interval: { type: "string" },
  out: { type: "string" },
  "archive-version": { type: "string" },
  notes: { type: "string" },
  horizon: { type: "string" },
  "from-archive": { type: "string" },
  archive: { type: "string", multiple: true },
  "trust-sha256": { type: "string", multiple: true },
  org: { type: "string" },
  package: { type: "string" },
  version: { type: "string" },
  hash: { type: "string" },
  ledger: { type: "string" },
  recorded: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
};

/** Which options each command takes besides the settings: a misplaced one is a mistake, not a no-op. */
const COMMANDS = {
  "catch-up": ["from-ledger"],
  poll: ["from-ledger", "interval"],
  replay: ["from-ledger", "to-ledger"],
  status: [],
  export: ["out", "archive-version", "notes"],
  verify: [],
  references: ["out", "archive-version", "notes", "from-archive", "horizon"],
  "verify-references": [],
  lookup: ["org", "package", "version", "hash", "ledger", "recorded", "archive", "trust-sha256", "horizon"],
};
const SETTINGS = ["contract", "rpc", "passphrase", "db", "page-limit", "json"];
const OFFLINE = new Set(["verify", "verify-references"]);

function number(values, key, min = 1) {
  if (values[key] === undefined) return undefined;
  const n = Number(values[key]);
  if (!Number.isInteger(n) || n < min) throw new ConfigError(`--${key} must be a whole number from ${min}.`);
  return n;
}

const range = (r) => (r.from === r.through ? `${r.from}` : `${r.from} to ${r.through}`);
const ledgers = (r) => `${r.from === r.through ? "ledger" : "ledgers"} ${range(r)}`;
const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * Runs one command and returns its exit code.
 *
 * @param {{ out?: Function, err?: Function, env?: object, signal?: AbortSignal, source?: object, hooks?: object }} io  replaced in tests
 */
export async function main(argv, { out = console.log, err = console.error, env = process.env, signal, source: retry = {}, hooks } = {}) {
  let store;
  try {
    let parsed;
    try {
      parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
    } catch (e) {
      throw new ConfigError(e.message);
    }
    const { values, positionals } = parsed;
    const [command, ...rest] = positionals;
    if (values.help || !command) {
      out(USAGE);
      return values.help ? EXIT.OK : EXIT.USAGE;
    }
    if (!Object.hasOwn(COMMANDS, command)) throw new ConfigError(`There is no command "${command}". See tugma-collect --help.`);
    const stray = Object.keys(values).find((k) => !SETTINGS.includes(k) && !COMMANDS[command].includes(k));
    if (stray) throw new ConfigError(`${command} takes no --${stray}.`);
    if (rest.length !== (OFFLINE.has(command) ? 1 : 0)) throw new ConfigError(OFFLINE.has(command) ? `${command} needs one archive folder.` : `${command} takes no "${rest[0]}".`);

    const say = (text, object) => out(values.json ? JSON.stringify(object) : text);
    if (command === "verify") return reportVerification(verifyArchive(rest[0]), say);
    if (command === "verify-references") return reportVerification(verifyReferenceArchive(rest[0]), say, "reference archive");
    if (command === "references" || command === "lookup") {
      const config = resolveConfig(
        { contractId: values.contract, rpcUrl: values.rpc, networkPassphrase: values.passphrase, db: values.db, horizonUrl: values.horizon, trustedSha256: values["trust-sha256"] },
        env,
      );
      const useStore = Boolean(values.db || env.COLLECTOR_DB);
      if (command === "references") return await runReferences(values, config, useStore, { say, out, hooks });
      return await runLookup(values, config, useStore, { say, hooks });
    }

    const config = resolveConfig(
      { contractId: values.contract, rpcUrl: values.rpc, networkPassphrase: values.passphrase, db: values.db, pageLimit: number(values, "page-limit") },
      env,
    );
    // Everything wrong with the command is said before a file is made or the network is used.
    const fromLedger = number(values, "from-ledger");
    const toLedger = number(values, "to-ledger");
    const intervalMs = (number(values, "interval") ?? 5) * 1000;
    if (command === "replay" && fromLedger === undefined) throw new ConfigError("replay needs --from-ledger.");
    if (command === "export" && !values.out) throw new ConfigError("export needs --out DIR.");
    store = openStore(config.db, config, { hooks });
    if (command === "status") return reportStatus(store, config, say);
    if (command === "export") {
      const m = exportArchive(store, values.out, { archiveVersion: values["archive-version"], notes: values.notes });
      say(
        `Exported ${plural(m.events.count, "event")} of ${plural(m.events.packages, "package")} to ${values.out}\n` +
          `  ledgers ${m.coverage.from_ledger} to ${m.coverage.through_ledger}, ${m.coverage.complete ? "complete" : `${m.coverage.ledgers_missing} missing`}\n  content ${m.events.content_sha256}`,
        { event: "exported", out: values.out, manifest: m },
      );
      return m.coverage.complete ? EXIT.OK : EXIT.GAP;
    }

    const stop = signal ?? stopOnSignals(() => err("Stopping after this page."));
    const source = createSource(config, { ...retry, signal: stop });
    await source.checkNetwork();
    const log = (entry) => {
      if (values.json) return out(JSON.stringify({ at: new Date().toISOString(), ...entry }));
      if (entry.event === "rpc-unavailable") return err(`${entry.message}. Trying again.`);
      if (entry.gap) err(`Gap: ${ledgers(entry.gap)} no longer served by ${source.endpoint}. Recorded.`);
      const reach = entry.through_ledger === null ? `within ledger ${entry.from_ledger}` : ledgers({ from: entry.from_ledger, through: entry.through_ledger });
      out(`  ${reach}: ${entry.events ? `${plural(entry.events, "event")}, ${entry.new} new` : "no events"}`);
    };
    const options = { fromLedger, toLedger, limit: config.pageLimit, signal: stop, log };
    if (!values.json) out(`Reading ${config.contractId}\n  from ${source.endpoint} into ${config.db}`);

    let summary;
    if (command === "catch-up") summary = await catchUp(store, source, options);
    if (command === "replay") summary = await replay(store, source, options);
    if (command === "poll") summary = await poll(store, source, { ...options, intervalMs });
    const { missing } = store.coverage();
    say(
      `${summary.interrupted ? "Stopped" : "Done"}: ${plural(summary.pages, "page")} (${summary.empty_pages} empty), ${plural(summary.events_seen, "event")} seen, ${summary.events_new} new, ${store.eventCount()} stored.` +
        (missing.length ? `\nMissing: ledgers ${missing.map(range).join(", ")}. See the runbook on gaps.` : ""),
      { event: "summary", command, ...summary, stored: store.eventCount(), missing },
    );
    return missing.length ? EXIT.GAP : EXIT.OK;
  } catch (e) {
    err(e.message ?? String(e));
    return exitCodeFor(e);
  } finally {
    store?.close();
  }
}

/** The first Ctrl+C or SIGTERM finishes the page in hand; a second one stops at once, which is safe too. */
function stopOnSignals(onFirst) {
  const controller = new AbortController();
  for (const name of ["SIGINT", "SIGTERM"]) {
    process.once(name, () => {
      if (!controller.signal.aborted) onFirst();
      controller.abort();
    });
  }
  return controller.signal;
}

function reportStatus(store, config, say) {
  const ids = { contractId: config.contractId, networkPassphrase: config.networkPassphrase };
  const checkpoint = store.checkpoint();
  const coverage = store.coverage();
  const records = [...store.events()].map((e) => toRecord(e, ids));
  const byType = Object.entries(Object.groupBy(records, (r) => r.type ?? "undecoded")).map(([type, list]) => [type, list.length]);
  const status = {
    event: "status",
    contract_id: config.contractId,
    network_passphrase: config.networkPassphrase,
    events: records.length,
    by_type: Object.fromEntries(byType),
    content_sha256: contentHash(records),
    coverage,
    gaps_detected: store.gapsDetected(),
    checkpoint,
  };
  say(
    [
      `Contract   ${config.contractId}`,
      `Events     ${records.length}${byType.length ? ` (${byType.map(([t, n]) => `${n} ${t}`).join(", ")})` : ""}`,
      `Content    ${status.content_sha256}`,
      `Covered    ${coverage.segments.length ? coverage.segments.map((s) => `ledgers ${range(s)}`).join(", ") : "nothing yet"}`,
      `Missing    ${coverage.missing.length ? coverage.missing.map((s) => `ledgers ${range(s)}`).join(", ") : "none"}`,
      `Next       ${checkpoint ? `ledger ${checkpoint.next_ledger}, saved ${checkpoint.updated_at} (commit ${checkpoint.seq})` : "not started"}`,
    ].join("\n"),
    status,
  );
  return coverage.missing.length ? EXIT.GAP : EXIT.OK;
}

function reportVerification({ ok, checks, manifest }, say, what = "archive") {
  const lines = checks.map((c) => `  [${c.ok ? "ok" : "FAIL"}] ${c.name}: ${c.detail}`);
  say(`${ok ? "VALID" : "INVALID"}: ${ok ? `${what} ${manifest.archive_version} is whole and consistent.` : `this ${what} can't be relied on.`}\n${lines.join("\n")}`, {
    event: "verification",
    ok,
    checks,
    ...(manifest ? { archive_version: manifest.archive_version, content_sha256: manifest.events?.content_sha256 } : {}),
  });
  return ok ? EXIT.OK : EXIT.INTEGRITY;
}

/** Builds a reference archive from the store (--db) or a published event archive (--from-archive). */
async function runReferences(values, config, useStore, { say, out, hooks }) {
  if (!values.out) throw new ConfigError("references needs --out DIR.");
  if (!/^\d+\.\d+\.\d+$/.test(values["archive-version"] ?? "")) throw new ConfigError("references needs --archive-version like 1.0.0.");
  if (Boolean(values["from-archive"]) === useStore) throw new ConfigError("Give exactly one of --db (your store) or --from-archive DIR.");
  let records;
  let source;
  if (useStore) {
    const store = openStore(config.db, config, { hooks });
    try {
      const ids = { contractId: config.contractId, networkPassphrase: config.networkPassphrase };
      records = [...store.events()].map((e) => toRecord(e, ids));
      source = { kind: "store", content_sha256: contentHash(records) };
    } finally {
      store.close();
    }
  } else {
    const read = readImport(values["from-archive"]);
    if (read.kind !== "events") throw new ConfigError(`${values["from-archive"]} is not an event archive.`);
    if (read.manifest.contract_id !== config.contractId || read.manifest.network_passphrase !== config.networkPassphrase) {
      throw new ConfigError(`${values["from-archive"]} holds events of ${read.manifest.contract_id} on "${read.manifest.network_passphrase}". Pass its --contract and --passphrase.`);
    }
    const raw = readFileSync(join(values["from-archive"], "events.jsonl"), "utf8");
    records = raw.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    source = { kind: "event-archive", archive_version: read.manifest.archive_version, sha256: sha256(raw), content_sha256: read.manifest.events.content_sha256 };
  }
  const log = (e) => (values.json ? out(JSON.stringify(e)) : out(`  ${e.package_id} v${e.version}: ${e.transaction_hash} (from ${e.via})`));
  const { references, skipped } = await buildReferences(records, config, { log });
  for (const s of skipped) out(`  skipped ${s.event_id}: ${s.reason}`);
  const m = exportReferences(references, values.out, { archiveVersion: values["archive-version"], notes: values.notes ?? null, contractId: config.contractId, networkPassphrase: config.networkPassphrase, source });
  say(`Exported ${plural(m.references.count, "reference")} of ${plural(m.references.packages, "package")} to ${values.out}\n  SHA-256 ${m.references.sha256} (pin this to trust it)`, { event: "references-exported", out: values.out, manifest: m, skipped });
  return skipped.length ? EXIT.GAP : EXIT.OK;
}

const SOURCE_LABEL = { TRUSTED_CAPTURE: "trusted local capture", CORROBORATED_IMPORT: "corroborated import", IMPORT: "imported candidate" };

async function runLookup(values, config, useStore, { say, hooks }) {
  for (const k of ["org", "package", "version", "hash", "ledger"]) if (!values[k]) throw new ConfigError(`lookup needs --${k}.`);
  const expected = {
    org: values.org,
    package_id: values.package,
    version: number(values, "version"),
    canonical_hash: values.hash.toLowerCase(),
    ledger: number(values, "ledger"),
  };
  if (!/^[0-9a-f]{64}$/.test(expected.canonical_hash)) throw new ConfigError("--hash must be the package's 64-character canonical SHA-256.");
  if (values.recorded && !/^[0-9a-f]{64}$/.test(values.recorded)) throw new ConfigError("--recorded must be a 64-character transaction hash.");
  let pins;
  try {
    pins = parsePins(config.trustedSha256);
  } catch (e) {
    throw new ConfigError(e.message);
  }
  const archives = values.archive ?? [];
  if (!archives.length && !useStore) throw new ConfigError("lookup needs --db (your store) or at least one --archive DIR.");
  const origins = archives.map((dir) => archiveOrigin(dir, readImport(dir), pins));
  let store;
  try {
    if (useStore) {
      store = openStore(config.db, config, { hooks });
      origins.unshift(storeOrigin(store, { contractId: config.contractId, networkPassphrase: config.networkPassphrase }));
    }
    const result = await lookupReference(expected, origins, config, { recorded: values.recorded ?? null });
    const lines = [
      `${result.status}${result.source ? `: ${SOURCE_LABEL[result.source]}` : ""}`,
      `  version   ${expected.org}/${expected.package_id} v${expected.version}, ledger ${expected.ledger}`,
      ...(result.reference ? [`  reference ${result.reference.transaction_hash}`, `  origin    ${result.origin}${result.corroborated_by ? `, corroborated by ${result.corroborated_by}` : ""}`] : []),
      ...origins.map((o) => `  archive   ${o.label}: ${o.kind}${o.sha256 ? ` sha256 ${o.sha256}` : ""} (${o.trusted ? "trusted" : "untrusted"})`),
      ...result.candidates.map((c) => `  candidate ${c.transaction_hash ?? "(none)"} from ${c.origin}: ${c.outcome}${c.code ? ` ${c.code}` : ""}. ${c.detail}`),
      ...result.conflicts.map((c) => `  CONFLICT  ${c}`),
    ];
    if (!result.candidates.length) lines.push("  no archive holds a reference for this version");
    say(lines.join("\n"), { event: "lookup", ...result, reference: result.reference, origins: origins.map(({ references: _, ...o }) => o) });
    if (result.status === "CONFIRMED") return EXIT.OK;
    if (result.status === "CONFLICT") return EXIT.INTEGRITY;
    return EXIT.GAP;
  } finally {
    store?.close();
  }
}
