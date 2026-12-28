import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { main, parseArgs } from "../src/cli.js";

const dir = new URL("../../docs/events/references/v1.0.0/", import.meta.url);
const files = { "manifest.json": readFileSync(new URL("manifest.json", dir), "utf8"), "references.jsonl": readFileSync(new URL("references.jsonl", dir), "utf8") };
const PINNED = "f1405220a046a9a54ad3e0486f77972f9cef1ecb20feb24077940a95743238cb";
const CONTRACT = "CDAAGUZXRMOUR5DUQ7OIZRPTIQIGXEMYE7IIX6NUSO4SWIYAWJWML6I3";
const refs = files["references.jsonl"].trim().split("\n").map((l) => JSON.parse(l));

const chain = {
  contractId: CONTRACT,
  async versionCount(org, pkg) { return refs.filter((r) => r.org === org && r.package_id === pkg).length; },
  async get(org, pkg, v) {
    const r = refs.find((x) => x.org === org && x.package_id === pkg && x.version === v);
    return r ? { org, package_id: pkg, version: v, hash: r.canonical_hash, attested_ledger: r.ledger } : null;
  },
};

async function run(argv, extra = {}) {
  const out = [];
  const err = [];
  const code = await main(argv, {
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    readFile: async (p) => {
      const name = String(p).split(/[\\/]/).pop();
      if (name in files) return files[name];
      if (name === "pkg.json") return JSON.stringify({ org: refs[0].org, package_id: refs[0].package_id });
      throw Object.assign(new Error("ENOENT"), { path: p });
    },
    reader: () => chain,
    ...extra,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("a pinned archive is trusted and exits 0", async () => {
  const r = await run(["references", "refs", "--contract", CONTRACT, "--trust-sha256", PINNED]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^TRUSTED ARCHIVE/);
  assert.match(r.out, /7 confirmed, 0 unconfirmed, 0 rejected/);
});

test("an unpinned archive exits 1 with candidates, and --corroborate can confirm it", async () => {
  const r = await run(["references", "refs", "--contract", CONTRACT, "--offline"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /UNTRUSTED ARCHIVE/);
  assert.match(r.out, /imported candidate/);
  const byHash = new Map(refs.map((x) => [x.transaction_hash, x.transaction]));
  const c = await run(["references", "refs", "--contract", CONTRACT, "--corroborate"], { corroborate: async (h) => ({ ...byHash.get(h), endpoint: "h" }) });
  assert.equal(c.code, 0);
  assert.match(c.out, /corroborated by the network/);
});

test("--package lists each version's provenance", async () => {
  const r = await run(["references", "refs", "--contract", CONTRACT, "--trust-sha256", PINNED, "--package", "pkg.json", "--json"]);
  const body = JSON.parse(r.out);
  assert.equal(body.archive.status, "TRUSTED");
  assert.equal(body.provenance.summary.GAP, 0);
  assert.equal(r.code, 0);
});

test("a changed archive exits 2, and bad options are usage errors", async () => {
  const saved = files["references.jsonl"];
  files["references.jsonl"] = saved.replace(refs[0].canonical_hash, "0".repeat(64));
  try {
    const r = await run(["references", "refs", "--contract", CONTRACT, "--offline"]);
    assert.equal(r.code, 2);
    assert.match(r.out, /INVALID ARCHIVE/);
  } finally {
    files["references.jsonl"] = saved;
  }
  assert.equal((await run(["references", "missing-folder", "--offline"], { readFile: async () => { throw new Error("ENOENT"); } })).code, 2);
  assert.throws(() => parseArgs(["references", "refs", "--trust-sha256", "abc"]), /64-character/);
  assert.throws(() => parseArgs(["references", "refs", "--offline", "--package", "p.json"]), /can't be combined/);
  assert.throws(() => parseArgs(["pkg.json", "--corroborate"]), /Unknown option/);
});
