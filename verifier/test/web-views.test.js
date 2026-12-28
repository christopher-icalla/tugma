import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as sdk from "@stellar/stellar-sdk";
import { classify } from "../web/check.js";
import { archiveViewModel, evidenceViewModel } from "../web/view.js";
import { runPage } from "./compat/page.js";

const fixture = (id) => JSON.parse(readFileSync(new URL(`./compat/fixtures/${id}.json`, import.meta.url), "utf8"));

test("dropped files are told apart by their format", () => {
  const kinds = classify([
    { name: "a.json", text: JSON.stringify({ format: "tugma.evidence-package" }) },
    { name: "b.json", text: JSON.stringify({ format: "tugma.evidence-item" }) },
    { name: "manifest.json", text: JSON.stringify({ format: "tugma.reference-archive" }) },
    { name: "references.jsonl", text: "" },
    { name: "c.json", text: "{" },
  ]).map((f) => f.kind);
  assert.deepEqual(kinds, ["package", "evidence", "archive-manifest", "archive-data", "unreadable"]);
});

test("evidence view model shows the record's verdict and its package", async () => {
  const { result } = await runPage(sdk, fixture("08-document-valid"));
  const vm = evidenceViewModel(result);
  assert.equal(vm.title, "VALID");
  assert.equal(vm.package.title, "VALID");
  const bad = evidenceViewModel((await runPage(sdk, fixture("10-document-not-listed"))).result);
  assert.equal(bad.title, "NOT VALID: NOT IN PACKAGE");
});

test("archive view model shows trust, references and per-version provenance", async () => {
  const { result } = await runPage(sdk, fixture("12-provenance-pinned-archive"));
  const vm = archiveViewModel(result);
  assert.equal(vm.title, "TRUSTED ARCHIVE");
  assert.ok(vm.references.every((r) => r.status === "CONFIRMED"));
  assert.equal(vm.versions.at(-1).status, "GAP");
});

test("the page asks for both archive files", async () => {
  const f = fixture("12-provenance-pinned-archive");
  const { checkFiles } = await import("../web/check.js");
  const r = await checkFiles(sdk, [{ name: "manifest.json", text: f.input.archive.manifest }], { contractId: "C" }, { networkPassphrase: "x" });
  assert.equal(r.kind, "error");
});
