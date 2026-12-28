import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import * as sdk from "@stellar/stellar-sdk";
import { runCli } from "./compat/cli.js";
import { runPage } from "./compat/page.js";
import { runLibrary } from "./compat/library.js";
import { expectedVerdict, verdict } from "./compat/verdict.js";

const dir = new URL("./compat/fixtures/", import.meta.url);
export const FIXTURES = readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(readFileSync(new URL(f, dir), "utf8")));

test("twelve fixtures cover every case the release promises", () => {
  assert.equal(FIXTURES.length, 12);
  const covers = new Set(FIXTURES.map((f) => f.covers));
  for (const c of ["original", "modified", "mismatched", "malformed", "signed", "per-document", "history", "provenance"]) assert.ok(covers.has(c), c);
});

for (const fixture of FIXTURES) {
  test(`library: ${fixture.id}`, async () => {
    assert.deepEqual(verdict(fixture, await runLibrary(sdk, fixture)), expectedVerdict(fixture));
  });
}

for (const fixture of FIXTURES) {
  test(`cli: ${fixture.id}`, async () => {
    const { code, result, stderr } = await runCli(fixture);
    assert.ok(result, stderr);
    assert.deepEqual(verdict(fixture, result), expectedVerdict(fixture));
    assert.equal(code, fixture.expected.exit, "exit code");
  });
}

for (const fixture of FIXTURES) {
  test(`browser page logic (web/check.js): ${fixture.id}`, async () => {
    const { kind, result } = await runPage(sdk, fixture);
    assert.notEqual(kind, "error");
    assert.deepEqual(verdict(fixture, result), expectedVerdict(fixture));
  });
}
