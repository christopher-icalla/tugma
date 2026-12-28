// Runs every compatibility fixture through the page's check path (web/check.js)
// in a real browser, with the SDK's browser build, and publishes the verdicts.
import { runPage } from "./page.js";
import { verdict } from "./verdict.js";

const sdk = globalThis.StellarSdk;
const names = await (await fetch("/__fixtures")).json();
const results = [];
for (const name of names) {
  const fixture = await (await fetch(`/test/compat/fixtures/${name}`)).json();
  try {
    const { kind, result, message } = await runPage(sdk, fixture);
    results.push({ id: fixture.id, kind, verdict: kind === "error" ? { error: message } : verdict(fixture, result) });
  } catch (e) {
    results.push({ id: fixture.id, kind: "exception", verdict: { error: String(e?.stack ?? e) } });
  }
}
document.getElementById("out").textContent = JSON.stringify(results, null, 2);
globalThis.__RESULTS = results;
