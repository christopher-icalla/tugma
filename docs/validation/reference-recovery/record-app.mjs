/**
 * Records archive-based reference recovery in the TUGMA app, against the
 * separate Testnet contract: sync shows coverage gaps (the RPC no longer holds
 * the events), a crafted archive is rejected, the pinned reference archive
 * recovers the references, and a reviewer inspects one and its source.
 *
 * Needs Playwright, the API started with backend/scripts/reference-recovery-demo.js
 * applied (STELLAR_CONTRACT_ID set to the separate contract, the archive's
 * checksum in STELLAR_TRUSTED_ARCHIVE_SHA256) and the web app. Credentials come
 * from the environment and are never written out:
 *
 *   APP_URL=http://localhost:3000 LOGIN_EMAIL=… LOGIN_PASSWORD=… node record-app.mjs <repo root>
 */
import { chromium } from "playwright";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.argv[2];
const OUT = join(ROOT, "docs", "validation", "reference-recovery");
const REFS = join(ROOT, "docs", "events", "references", "v1.0.0");
const { APP_URL = "http://localhost:3000", LOGIN_EMAIL, LOGIN_PASSWORD } = process.env;
if (!ROOT || !LOGIN_EMAIL || !LOGIN_PASSWORD) throw new Error("usage: APP_URL=… LOGIN_EMAIL=… LOGIN_PASSWORD=… node record-app.mjs <repo root>");

const expected = JSON.parse(readFileSync(join(OUT, "expected.json"), "utf8"));
const fixtures = JSON.parse(readFileSync(join(ROOT, "docs", "events", "references", "fixtures.json"), "utf8"));
const packages = [...new Set(readFileSync(join(REFS, "references.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).package_id))];
const sha = (b) => createHash("sha256").update(b).digest("hex");

// An archive with one changed reference per refusal the app must make.
const crafted = join(OUT, ".crafted");
rmSync(crafted, { recursive: true, force: true });
mkdirSync(crafted);
const rejectNames = ["wrong-network", "wrong-contract", "changed-envelope", "relabelled-package", "forged-result"];
writeFileSync(join(crafted, "references.jsonl"), rejectNames.map((n) => `${JSON.stringify(fixtures.cases.find((c) => c.name === n).reference)}\n`).join(""));
writeFileSync(join(crafted, "manifest.json"), readFileSync(join(REFS, "manifest.json")));

const started = new Date();
const steps = [];
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, recordVideo: { dir: OUT, size: { width: 1366, height: 900 } } });
const page = await context.newPage();
const wait = (ms) => page.waitForTimeout(ms);
const caption = (text) => page.evaluate((t) => {
  let d = document.getElementById("rec-caption");
  if (!d) { d = document.createElement("div"); d.id = "rec-caption"; document.body.append(d); }
  d.style.cssText = "position:fixed;left:0;right:0;bottom:0;padding:14px 24px;background:#0b5cad;color:#fff;font:17px sans-serif;z-index:99999";
  d.textContent = t;
}, text);

await page.goto(`${APP_URL}/login`);
await page.fill('[data-testid="login-email"]', LOGIN_EMAIL);
await page.fill('[data-testid="login-password"]', LOGIN_PASSWORD);
await page.click('[data-testid="login-submit"]');
await page.waitForURL(/\/app\//);
await page.goto(`${APP_URL}/app/reports`);
await page.waitForSelector(`[data-testid="report-${packages[0]}"]`);
await caption("TUGMA, recorded by script. Six synthetic packages attested on a separate Testnet contract on 16 Dec 2026.");
await wait(4000);

// 1. Sync from chain: the contract has every version, the RPC no longer has their events.
for (const pkg of packages) {
  await page.locator(`[data-testid="report-${pkg}"]`).scrollIntoViewIfNeeded();
  await caption(`Sync from chain: ${pkg}. The contract state is read live from Testnet.`);
  const res = page.waitForResponse((r) => r.url().includes(`/stellar/packages/${pkg}/sync`));
  await page.click(`[data-testid="sync-btn-${pkg}"]`);
  const body = await (await res).json();
  steps.push({ step: "sync", package_id: pkg, statuses: body.attestations.map((a) => a.provenance.status), message: body.message });
  await wait(1500);
}
await page.locator(`[data-testid="report-${packages[1]}"]`).scrollIntoViewIfNeeded();
await caption("Every version is on-chain, but the RPC no longer holds the events, so each transaction reference is a coverage gap.");
await wait(5000);
await page.screenshot({ path: join(OUT, "app-1-gaps.png") });

// 2. A crafted archive: every candidate is refused.
const importBox = page.locator('[data-testid="reference-import"]');
await importBox.scrollIntoViewIfNeeded();
await caption("Archive import. First, an archive with five changed references: wrong network, wrong contract, changed envelope, relabelled package, forged result.");
await wait(3500);
await page.setInputFiles('[data-testid="import-manifest"]', join(crafted, "manifest.json"));
await page.setInputFiles('[data-testid="import-data"]', join(crafted, "references.jsonl"));
await wait(2500);
let res = page.waitForResponse((r) => r.url().endsWith("/stellar/reference-imports") && r.request().method() === "POST");
await page.click('[data-testid="import-submit"]');
let body = await (await res).json();
steps.push({ step: "import crafted archive", archive_sha256: body.import.archive_sha256, trusted: body.import.trusted, outcomes: body.results.map((r) => [r.outcome, r.code]) });
await page.waitForSelector('[data-testid="import-result"]');
await wait(6000);
await page.screenshot({ path: join(OUT, "app-2-rejected.png") });

// 3. The pinned reference archive: the references come back as trusted captures.
await caption("Now reference archive v1.0.0. Its SHA-256 is pinned on the server, so it is a trusted capture.");
await page.setInputFiles('[data-testid="import-manifest"]', join(REFS, "manifest.json"));
await page.setInputFiles('[data-testid="import-data"]', join(REFS, "references.jsonl"));
await wait(4000);
res = page.waitForResponse((r) => r.url().endsWith("/stellar/reference-imports") && r.request().method() === "POST");
await page.click('[data-testid="import-submit"]');
body = await (await res).json();
steps.push({ step: "import pinned reference archive", archive_sha256: body.import.archive_sha256, trusted: body.import.trusted, summary: body.import.summary, recovered: body.results.filter((r) => r.outcome === "RECOVERED").map((r) => ({ package_id: r.package_id, version: r.version, transaction_hash: r.transaction_hash, source: r.source })) });
await wait(6000);
await page.screenshot({ path: join(OUT, "app-3-recovered.png") });

// 4. A reviewer inspects one historical reference and its source.
const pkg = expected.references[0].expected.package_id;
await page.locator(`[data-testid="report-${pkg}"]`).scrollIntoViewIfNeeded();
await caption(`${pkg}: confirmed, from a trusted local capture. Inspect the reference.`);
await wait(3000);
await page.click(`[data-testid="inspect-reference-${pkg}-v1"]`);
await page.waitForSelector(`[data-testid="inspector-history-${pkg}-v1"]`);
await page.locator(`[data-testid="reference-inspector-${pkg}-v1"]`).scrollIntoViewIfNeeded();
const shown = await page.locator(`[data-testid="reference-inspector-${pkg}-v1"]`).innerText();
steps.push({ step: "inspect reference", package_id: pkg, shows_transaction: shown.includes(expected.references[0].transaction_hash), shows_source: /trusted local capture/.test(shown), shows_archive: shown.includes(expected.trusted_archive.sha256) });
await caption("The transaction, its source, the archive's SHA-256 and the Attested event, and every import that mentioned this version.");
await wait(8000);
await page.screenshot({ path: join(OUT, "app-4-inspect.png") });

const video = page.video();
await context.close();
await browser.close();
renameSync(await video.path(), join(OUT, "app-recording.webm"));
rmSync(crafted, { recursive: true, force: true });

const recovered = steps.find((s) => s.step === "import pinned reference archive").recovered;
const checks = {
  gaps_after_sync: steps.filter((s) => s.step === "sync").every((s) => s.statuses.every((x) => x === "GAP")),
  crafted_all_rejected: steps[packages.length].outcomes.every(([o]) => o === "REJECTED"),
  expected_recovered: expected.references.every((e) => recovered.some((r) => r.package_id === e.expected.package_id && r.version === e.expected.version && r.transaction_hash === e.transaction_hash && r.source === "TRUSTED_CAPTURE")),
  inspector_shows_source: Object.values(steps.at(-1)).every((v) => v !== false),
};
const git = (...a) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8" }).trim();
const files = ["app-recording.webm", "app-1-gaps.png", "app-2-rejected.png", "app-3-recovered.png", "app-4-inspect.png"];
writeFileSync(join(OUT, "app-run.json"), `${JSON.stringify({
  recording: "app-recording.webm",
  recorded_at: started.toISOString(),
  recorder: "docs/validation/reference-recovery/record-app.mjs",
  source_commit: git("rev-parse", "HEAD"),
  source_tree_clean: git("status", "--porcelain", "--", "backend/src", "frontend/src", "collector/src").length === 0,
  setup: "Local API and web app; throwaway Postgres prepared with backend/scripts/reference-recovery-demo.js; synthetic data only.",
  network_passphrase: expected.network_passphrase,
  contract_id: expected.contract_id,
  endpoints: { rpc: "https://soroban-testnet.stellar.org", horizon: "https://horizon-testnet.stellar.org" },
  trusted_archive: expected.trusted_archive,
  steps,
  checks,
  all_as_expected: Object.values(checks).every(Boolean),
  sha256: Object.fromEntries(files.map((f) => [f, sha(readFileSync(join(OUT, f)))])),
}, null, 2)}\n`);
console.log(JSON.stringify(checks));
