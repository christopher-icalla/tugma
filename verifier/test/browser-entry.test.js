import { test } from "node:test";
import assert from "node:assert/strict";
import * as node from "../src/index.js";
import * as browser from "../src/browser.js";

test("the browser entry exports everything the Node.js entry does, except the SDK-bound reader", () => {
  const missing = Object.keys(node).filter((k) => !(k in browser) && k !== "testnetReader");
  assert.deepEqual(missing, []);
  assert.equal("testnetReader" in browser, false);
});

test("the browser entry imports no Node.js module or the SDK", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/browser.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /from "node:|@stellar\/stellar-sdk/);
});
