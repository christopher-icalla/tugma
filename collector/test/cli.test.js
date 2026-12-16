import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli.js";
import { EXIT } from "../src/errors.js";
import { CONTRACT, setup, story } from "./helpers.js";

const ROOT = join(import.meta.dirname, "..");

async function cli(t, chain = {}) {
  const env = await setup(t, { events: story(), oldest: 900, latest: 1200, ...chain });
  const run = async (...argv) => {
    const out = [];
    const err = [];
    const settings = argv[0] === "verify" ? [] : ["--rpc", env.rpc.url, "--contract", CONTRACT, "--db", env.db];
    const code = await main([...argv, ...settings], { out: (l) => out.push(l), err: (l) => err.push(l), env: {}, source: { attempts: 1 }, signal: new AbortController().signal });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  return { ...env, run };
}

test("collects, reports, exports and verifies from the command line", async (t) => {
  const { run, dir } = await cli(t);
  const first = await run("catch-up", "--from-ledger", "950", "--page-limit", "5");
  assert.equal(first.code, EXIT.OK, first.err);
  assert.match(first.out, /4 pages \(0 empty\), 17 events seen, 17 new, 17 stored/);
  assert.match((await run("replay", "--from-ledger", "950")).out, /17 events seen, 0 new, 17 stored/);
  assert.match((await run("status")).out, /7 attested, 7 countersigned/);
  const out = join(dir, "v1");
  assert.equal((await run("export", "--out", out, "--archive-version", "1.0.0")).code, EXIT.OK);
  const verified = await run("verify", out);
  assert.equal(verified.code, EXIT.OK);
  assert.match(verified.out, /^VALID/);
});

test("exits 2 and names the ledgers when history is missing", async (t) => {
  const { run } = await cli(t, { oldest: 1045 });
  const r = await run("catch-up", "--from-ledger", "1000");
  assert.equal(r.code, EXIT.GAP);
  assert.match(r.err, /Gap: ledgers 1000 to 1045/);
  assert.match(r.out, /Missing: ledgers 1000 to 1045/);
  assert.equal((await run("status")).code, EXIT.GAP);
});

test("prints one JSON object per line for other programs", async (t) => {
  const { run } = await cli(t);
  const lines = (await run("catch-up", "--from-ledger", "950", "--json")).out.split("\n").map((l) => JSON.parse(l));
  assert.deepEqual([lines[0].event, lines.at(-1).event, lines.at(-1).stored], ["page", "summary", 17]);
});

test("refuses an RPC of another network before storing anything", async (t) => {
  const { run, open } = await cli(t, { passphrase: "Public Global Stellar Network ; September 2015" });
  const r = await run("catch-up");
  assert.equal(r.code, EXIT.INTEGRITY);
  assert.match(r.err, /serves "Public Global/);
  assert.equal(open().checkpoint(), null);
});

test("tells an RPC failure from wrong usage", async (t) => {
  const { run } = await cli(t, { down: 99 });
  assert.equal((await run("catch-up")).code, EXIT.PROVIDER);
  for (const argv of [["nonsense"], ["catch-up", "--nope"], ["catch-up", "--interval", "5"], ["catch-up", "--from-ledger", "x"], ["replay"], ["export"], ["status", "extra"]]) {
    assert.equal((await run(...argv)).code, EXIT.USAGE, argv.join(" "));
  }
  assert.equal(await main([], { out: () => {}, err: () => {} }), EXIT.USAGE);
  assert.equal(await main(["--help"], { out: () => {}, err: () => {} }), EXIT.OK);
});

test("runs as its own program with an empty environment: no TUGMA credentials", async (t) => {
  const { rpc, db } = await cli(t);
  const args = [join(ROOT, "bin", "tugma-collect.js"), "catch-up", "--rpc", rpc.url, "--contract", CONTRACT, "--db", db, "--from-ledger", "950"];
  // Windows needs SystemRoot to open a socket; nothing else is passed.
  const env = process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
  const { code, stdout, stderr } = await new Promise((r) => execFile(process.execPath, args, { env }, (e, stdout, stderr) => r({ code: e?.code ?? 0, stdout, stderr })));
  assert.equal(code, 0, stderr);
  assert.match(stdout, /17 stored/);
  assert.equal(stderr, "");
});

test("uses nothing of TUGMA's: no other package, no keys, only its own settings", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.deepEqual(Object.keys(pkg.dependencies), ["@stellar/stellar-sdk"]);
  for (const file of readdirSync(join(ROOT, "src"))) {
    const code = readFileSync(join(ROOT, "src", file), "utf8");
    assert.doesNotMatch(code, /from "\.\.\/\.\./, file);
    assert.doesNotMatch(code, /Keypair|\.sign\(|sendTransaction|fromSecret/, file);
    for (const [, name] of code.matchAll(/env\.([A-Z_]+)/g)) assert.match(name, /^COLLECTOR_/, file);
  }
});
