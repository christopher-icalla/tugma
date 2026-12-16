#!/usr/bin/env node
/**
 * Holds an archive against the list of transactions that made its events
 * (create-events.js): every expected event is there, with the right contents
 * and transaction, and nothing else is. With --same-as, also against an
 * archive somebody else collected. Offline; writes a report with --report.
 *
 *   node capture/check-archive.js ARCHIVE TRANSACTIONS.json [--same-as ARCHIVE] [--report FILE]
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { canonicalJson, sha256 } from "../src/canonical.js";
import { verifyArchive } from "../src/verify-archive.js";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { "same-as": { type: "string" }, report: { type: "string" } } });
const [archive, source] = positionals;
if (!archive || !source) throw new Error("Usage: check-archive.js ARCHIVE TRANSACTIONS.json [--same-as ARCHIVE] [--report FILE]");

const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });

const verified = verifyArchive(archive);
check("The archive verifies on its own", verified.ok, verified.checks.filter((c) => !c.ok).map((c) => c.detail).join("; ") || `${verified.checks.length} checks`);
const { manifest } = verified;
const made = json(source);
const expected = made.transactions.filter((t) => t.expects);
const records = readFileSync(join(archive, "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

check("Same contract", manifest.contract_id === made.contract_id, made.contract_id);
const shape = (hash, ledger, e) => canonicalJson({ hash, ledger, ...e });
const found = records.map((r) => shape(r.transaction.hash, r.ledger, { type: r.type, ...r.topics, ...r.data }));
const wanted = expected.map((t) => shape(t.hash, t.ledger, t.expects));
const missing = wanted.filter((w) => !found.includes(w));
const extra = found.filter((f) => !wanted.includes(f));
check("Every transaction's event is there", missing.length === 0, missing.length ? `missing ${missing[0]}` : `${wanted.length} of ${wanted.length}`);
check("Nothing else is", extra.length === 0 && new Set(found).size === found.length, extra.length ? `unexpected ${extra[0]}` : `${found.length} events, all expected, none twice`);
check("At least 5 packages were attested and countersigned", ["attested", "countersigned"].every((type) => new Set(records.filter((r) => r.type === type).map((r) => r.topics.package_id)).size >= 5), `${manifest.events.packages} packages`);

const packages = join(dirname(source), "packages");
const hashes = new Set(records.filter((r) => r.type === "attested").map((r) => r.data.hash));
const files = readdirSync(packages).map((f) => json(join(packages, f)));
check("The package files have the hashes the events carry", files.length === hashes.size && files.every((p) => sha256(canonicalJson(p.manifest)) === p.canonical_hash && hashes.has(p.canonical_hash)), `${files.length} files`);

if (values["same-as"]) {
  const other = verifyArchive(values["same-as"]);
  const same = other.ok && other.manifest.events.content_sha256 === manifest.events.content_sha256;
  check("Same content as the other archive", same, `${manifest.events.content_sha256} and ${other.manifest?.events.content_sha256}`);
}

const ok = checks.every((c) => c.ok);
for (const c of checks) console.log(`[${c.ok ? "ok" : "FAIL"}] ${c.name}: ${c.detail}`);
if (values.report) {
  const { coverage, provenance, events } = manifest;
  const report = {
    ok,
    checked_at: new Date().toISOString(),
    environment: {
      platform: `${process.platform} ${process.arch}`,
      node: process.versions.node,
      github_run: process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : null,
      commit: process.env.GITHUB_SHA ?? null,
    },
    checks,
    content_sha256: events.content_sha256,
    events: events.count,
    coverage: { from_ledger: coverage.from_ledger, through_ledger: coverage.through_ledger, complete: coverage.complete },
    pages: provenance.pages,
    empty_pages: provenance.empty_pages,
    sources: provenance.sources,
  };
  writeFileSync(values.report, `${JSON.stringify(report, null, 2)}\n`);
}
process.exitCode = ok ? 0 : 1;
