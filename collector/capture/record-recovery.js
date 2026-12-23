#!/usr/bin/env node
/**
 * Records the CLI side of archive-based reference recovery against live
 * Testnet, as an asciinema v2 recording plus a provenance file:
 *
 *   docs/validation/reference-recovery/cli-recording.cast
 *   docs/validation/reference-recovery/cli-transcript.txt
 *   docs/validation/reference-recovery/cli-run.json
 *
 * Every step runs the real tugma-collect command (except the first, which asks
 * the RPC directly what it still holds) and its output is captured as printed.
 *
 *   node capture/record-recovery.js
 */
import { spawn, execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../src/canonical.js";

const COLLECTOR = join(import.meta.dirname, "..");
const ROOT = join(COLLECTOR, "..");
const OUT = join(ROOT, "docs", "validation", "reference-recovery");
const REFS = "../docs/events/references/v1.0.0";
const EVENTS = "../docs/events/v1.0.0";
const RPC = "https://soroban-testnet.stellar.org";
const HORIZON = "https://horizon-testnet.stellar.org";
const expected = JSON.parse(readFileSync(join(OUT, "expected.json"), "utf8"));
const fixtures = JSON.parse(readFileSync(join(ROOT, "docs", "events", "references", "fixtures.json"), "utf8"));
const PIN = expected.trusted_archive.sha256;
const CONTRACT = expected.contract_id;
const allRefs = readFileSync(join(ROOT, "docs", "events", "references", "v1.0.0", "references.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

const started = Date.now();
const events = [];
const transcript = [];
const steps = [];
const emit = (text) => {
  events.push([(Date.now() - started) / 1000, "o", text.replaceAll("\n", "\r\n")]);
  transcript.push(text);
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

function lookupArgs(e, extra = []) {
  return ["lookup", "--contract", CONTRACT, "--org", e.org, "--package", e.package_id, "--version", String(e.version), "--hash", e.canonical_hash, "--ledger", String(e.ledger), ...extra];
}
const show = (args) => args.map((a) => (/^[0-9a-f]{64}$/.test(a) ? `${a.slice(0, 12)}…` : a)).join(" ");

async function step(title, args, { expect }) {
  emit(`\n\x1b[1;36m# ${title}\x1b[0m\n$ tugma-collect ${show(args)}\n`);
  await pause(600);
  const child = spawn(process.execPath, ["--no-warnings", "bin/tugma-collect.js", ...args], { cwd: COLLECTOR });
  let output = "";
  child.stdout.on("data", (d) => { output += d; emit(String(d)); });
  child.stderr.on("data", (d) => { output += d; emit(String(d)); });
  const code = await new Promise((r) => child.on("close", r));
  emit(`\x1b[2m[exit ${code}]\x1b[0m\n`);
  steps.push({ title, command: `tugma-collect ${args.join(" ")}`, exit_code: code, expected_exit: expect, ok: code === expect, output_sha256: sha256(output) });
  await pause(900);
}

// 0. Event unavailability, as the RPC reports it right now.
emit("\x1b[1;36m# 0. What the Testnet RPC still holds\x1b[0m\n");
const rpc = async (method, params = {}) => (await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()).result;
const health = await rpc("getHealth");
const notHeld = [];
for (const e of expected.references) if ((await rpc("getTransaction", { hash: e.transaction_hash })).status === "NOT_FOUND") notHeld.push(e.transaction_hash);
const latest = Math.max(...allRefs.map((r) => r.ledger));
emit(`RPC ${RPC}: ledgers ${health.oldestLedger} to ${health.latestLedger}\n` +
  `The 7 attestations are in ledgers ${Math.min(...allRefs.map((r) => r.ledger))} to ${latest}: ${health.oldestLedger > latest ? "older than anything the RPC holds" : "still held"}.\n` +
  `getTransaction says NOT_FOUND for ${notHeld.length} of the 5 expected references.\n`);
steps.push({ title: "RPC retention check", command: "getHealth + getTransaction (recorder)", rpc_oldest_ledger: health.oldestLedger, rpc_latest_ledger: health.latestLedger, expected_not_held: notHeld.length, ok: health.oldestLedger > latest && notHeld.length === 5 });
await pause(1500);

await step("1. Check the reference archive offline", ["verify-references", REFS], { expect: 0 });

for (const [i, e] of expected.references.entries()) {
  await step(`2.${i + 1} Recover expected reference ${i + 1} of 5 from the pinned capture (Horizon off, RPC has nothing)`,
    lookupArgs(e.expected, ["--archive", REFS, "--trust-sha256", PIN, "--horizon", "off"]), { expect: 0 });
}

const first = expected.references[0].expected;
await step("3. The same archive unpinned: corroborated live through Horizon", lookupArgs(first, ["--archive", REFS, "--rpc", RPC, "--horizon", HORIZON]), { expect: 0 });
await step("4. Unpinned, with no endpoint able to corroborate: stays a candidate", lookupArgs(first, ["--archive", REFS, "--horizon", "off"]), { expect: 2 });
await step("5. A published event archive, unpinned: each transaction fetched and checked", lookupArgs(expected.references[1].expected, ["--archive", EVENTS, "--rpc", RPC, "--horizon", HORIZON]), { expect: 0 });

// 6. Rejections: an archive holding one changed reference each.
// Inside the collector and named relatively, so no local path ends up in the recording.
const work = join(COLLECTOR, ".recording-rejects");
rmSync(work, { recursive: true, force: true });
mkdirSync(work);
try {
  for (const name of ["wrong-network", "wrong-contract", "changed-envelope", "relabelled-package", "hash-mismatch"]) {
    const c = fixtures.cases.find((x) => x.name === name);
    const dir = `.recording-rejects/${name}`;
    cpSync(join(COLLECTOR, REFS), join(COLLECTOR, dir), { recursive: true });
    writeFileSync(join(COLLECTOR, dir, "references.jsonl"), `${JSON.stringify(c.reference)}\n`);
    await step(`6. Reject: ${name} (${c.why}) -> ${c.code}`, lookupArgs(c.expected, ["--archive", dir, "--horizon", "off"]), { expect: 2 });
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

await step("7. A confirmed reference disagreeing with the recorded one is a conflict", lookupArgs(first, ["--archive", REFS, "--trust-sha256", PIN, "--recorded", "e".repeat(64), "--horizon", "off"]), { expect: 4 });
emit(`\n\x1b[1;32m${steps.filter((s) => s.ok).length} of ${steps.length} steps as expected.\x1b[0m\n`);

const header = { version: 2, width: 120, height: 36, timestamp: Math.floor(started / 1000), title: "TUGMA archive-based reference recovery (CLI, live Testnet)", env: { SHELL: "bash", TERM: "xterm-256color" } };
const cast = [JSON.stringify(header), ...events.map((e) => JSON.stringify(e))].join("\n") + "\n";
const text = transcript.join("").replace(/\x1b\[[0-9;]*m/g, "");
writeFileSync(join(OUT, "cli-recording.cast"), cast);
writeFileSync(join(OUT, "cli-transcript.txt"), text);
const git = (...a) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8" }).trim();
const run = {
  recording: "cli-recording.cast",
  transcript: "cli-transcript.txt",
  recorded_at: new Date(started).toISOString(),
  duration_s: Math.round((Date.now() - started) / 1000),
  recorder: "collector/capture/record-recovery.js",
  source_commit: git("rev-parse", "HEAD"),
  source_tree_clean: git("status", "--porcelain", "--", "collector", "docs/events").length === 0,
  node: process.versions.node,
  network_passphrase: expected.network_passphrase,
  contract_id: CONTRACT,
  endpoints: { rpc: RPC, horizon: HORIZON },
  trusted_archive: expected.trusted_archive,
  steps,
  all_as_expected: steps.every((s) => s.ok),
  sha256: { "cli-recording.cast": sha256(cast), "cli-transcript.txt": sha256(text) },
};
writeFileSync(join(OUT, "cli-run.json"), `${JSON.stringify(run, null, 2)}\n`);
console.log(`${steps.filter((s) => s.ok).length}/${steps.length} steps as expected; wrote ${OUT}`);
process.exit(run.all_as_expected ? 0 : 1);
