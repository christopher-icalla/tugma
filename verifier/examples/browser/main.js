import { createChainReader, TESTNET, verifyPackage } from "@tugma/verify/browser";

// The SDK is passed in: the browser entry imports nothing itself.
const chain = createChainReader(globalThis.StellarSdk, TESTNET);
const out = document.getElementById("out");

document.getElementById("file").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  out.textContent = "Checking against Stellar Testnet…";
  try {
    const result = await verifyPackage(JSON.parse(await file.text()), chain);
    out.textContent = [result.status, ...result.checks.map((c) => `${c.ok ? "ok  " : "FAIL"} ${c.name}: ${c.detail}`), "", result.limitation].join("\n");
  } catch (err) {
    out.textContent = `Could not check the file: ${err.message}`;
  }
});
