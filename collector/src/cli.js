import { parseArgs } from "node:util";
import { exportArchive } from "./archive.js";
import { catchUp, poll, replay } from "./collect.js";
import { resolveConfig } from "./config.js";
import { ConfigError, EXIT, exitCodeFor } from "./errors.js";
import { contentHash, toRecord } from "./record.js";
import { createSource } from "./rpc.js";
import { openStore } from "./store.js";
import { verifyArchive } from "./verify-archive.js";

const USAGE = `tugma-collect: collects the TUGMA attestation contract's public events from Stellar Testnet.

  tugma-collect catch-up [--from-ledger N]         read everything up to the latest ledger, then stop
  tugma-collect poll [--from-ledger N] [--interval S]   the same, then keep looking every S seconds (5)
  tugma-collect replay --from-ledger N [--to-ledger M]  read a range again: checks it, adds what is missing
  tugma-collect status                             what is stored, what it covers and what is missing
  tugma-collect export --out DIR --archive-version 1.0.0 [--notes TEXT]   publish an archive
  tugma-collect verify DIR                         check an archive, offline

Settings, each also read from the environment:
  --contract C…       COLLECTOR_CONTRACT_ID         contract to collect (default: TUGMA's public one)
  --rpc URL           COLLECTOR_RPC_URL             Soroban RPC (default: https://soroban-testnet.stellar.org)
  --passphrase TEXT   COLLECTOR_NETWORK_PASSPHRASE  network (default: Testnet)
  --db FILE           COLLECTOR_DB                  storage file (default: tugma-events.db)
  --page-limit N      events per page (default 100)
  --json              one JSON object per line, for other programs

No TUGMA account, key or server is used.

Exit codes: 0 done, 1 wrong usage, 2 done but ledgers are missing, 3 the RPC failed, 4 the data contradicts itself.`;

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
};
const SETTINGS = ["contract", "rpc", "passphrase", "db", "page-limit", "json"];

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
    if (rest.length !== (command === "verify" ? 1 : 0)) throw new ConfigError(command === "verify" ? "verify needs one archive folder." : `${command} takes no "${rest[0]}".`);

    const say = (text, object) => out(values.json ? JSON.stringify(object) : text);
    if (command === "verify") return reportVerification(verifyArchive(rest[0]), say);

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

function reportVerification({ ok, checks, manifest }, say) {
  const lines = checks.map((c) => `  [${c.ok ? "ok" : "FAIL"}] ${c.name}: ${c.detail}`);
  say(`${ok ? "VALID" : "INVALID"}: ${ok ? `archive ${manifest.archive_version} is whole and consistent.` : "this archive can't be relied on."}\n${lines.join("\n")}`, {
    event: "verification",
    ok,
    checks,
    ...(manifest ? { archive_version: manifest.archive_version, content_sha256: manifest.events?.content_sha256 } : {}),
  });
  return ok ? EXIT.OK : EXIT.INTEGRITY;
}
