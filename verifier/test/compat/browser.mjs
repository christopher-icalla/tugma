#!/usr/bin/env node
/**
 * Loads the compatibility fixtures in headless Chromium and checks that the
 * browser reaches the same verdict as the library and the CLI.
 *   pnpm test:browser          (first time: npx playwright install chromium)
 */
import { createServer } from "node:http";
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { chromium } from "playwright";
import { expectedVerdict } from "./verdict.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json" };
const names = readdirSync(FIXTURES).filter((f) => f.endsWith(".json")).sort();

const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  if (path === "/__fixtures") return res.writeHead(200, { "Content-Type": TYPES[".json"] }).end(JSON.stringify(names));
  const file = join(ROOT, normalize(path));
  if (!file.startsWith(ROOT)) return res.writeHead(404).end();
  try {
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/test/compat/browser-harness.html`;

const browser = await chromium.launch();
let failed = 0;
try {
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.error("page error:", e.message));
  await page.goto(url);
  await page.waitForFunction(() => Array.isArray(globalThis.__RESULTS), null, { timeout: 120000 });
  const results = await page.evaluate(() => globalThis.__RESULTS);
  const ua = await page.evaluate(() => navigator.userAgent);
  console.log(`browser: ${ua}`);
  for (const name of names) {
    const fixture = JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));
    const got = results.find((r) => r.id === fixture.id)?.verdict;
    const want = expectedVerdict(fixture);
    const ok = isDeepStrictEqual(got, want);
    if (!ok) failed += 1;
    console.log(`${ok ? "ok  " : "FAIL"}  ${fixture.id.padEnd(30)} ${JSON.stringify(got)}`);
    if (!ok) console.log(`      expected ${JSON.stringify(want)}`);
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `${failed} of ${names.length} fixtures differ in the browser` : `all ${names.length} fixtures reach the same verdict in the browser`);
process.exit(failed ? 1 : 0);
