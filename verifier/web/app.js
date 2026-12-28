import { createChainReader } from "../src/chain.js";
import { TESTNET } from "../src/network.js";
import { checkFiles } from "./check.js";
import { archiveViewModel, batchViewModel, evidenceViewModel, expectedHashFrom, viewModel } from "./view.js";

// The SDK's browser build (loaded by index.html with a pinned integrity hash).
const sdk = globalThis.StellarSdk;
const $ = (id) => document.getElementById(id);

const expectedHash = expectedHashFrom(location.search);
if (expectedHash) $("expected").textContent = `Checking for package ${expectedHash}`;

$("rpc").value = TESTNET.rpcUrl;
$("contract").value = TESTNET.contractId;
$("horizon").value = TESTNET.horizonUrl;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Appends a single package's result (checks, details, versions) to `out`. */
function renderDetails(out, vm) {
  const checks = el("ul", "checks");
  for (const c of vm.checks) checks.append(el("li", c.ok ? "ok" : "fail", `${c.ok ? "✓" : "✗"} ${c.text}`));
  out.append(checks);

  const dl = el("dl");
  for (const [k, v] of vm.details) dl.append(el("dt", null, k), el("dd", "mono", v));
  out.append(dl);

  if (vm.signers) {
    out.append(el("h3", null, vm.signers.title));
    if (vm.signers.account) out.append(el("p", "mono", vm.signers.account));
    const list = el("ul", "checks");
    for (const r of vm.signers.rows) {
      const li = el("li", r.ok ? "ok" : "fail", `${r.ok ? "✓" : "✗"} ${r.text}`);
      li.append(el("span", "mono hash", r.key));
      list.append(li);
    }
    out.append(list, el("p", vm.signers.ok ? "summary" : "warning", vm.signers.verdict));
    if (vm.signers.note) out.append(el("p", null, vm.signers.note));
    if (vm.signers.txLink) {
      const link = el("a", null, "View the attestation transaction on Stellar Expert");
      link.href = vm.signers.txLink;
      link.rel = "noopener noreferrer";
      link.target = "_blank";
      out.append(link);
    }
  }

  if (vm.versions.length) {
    out.append(el("h3", null, "Versions on-chain (newest first)"));
    const list = el("ol", "versions");
    for (const v of vm.versions) {
      const li = el("li", v.current ? "current" : null, v.text);
      li.append(el("span", "mono hash", v.hash));
      list.append(li);
    }
    out.append(list);
    if (vm.versionsOmitted) out.append(el("p", null, `… and ${vm.versionsOmitted} older version(s).`));
  }
  for (const w of vm.warnings) out.append(el("p", "warning", w));
}

function contractLink(href) {
  const link = el("a", null, "View the contract on Stellar Expert");
  link.href = href;
  link.rel = "noopener noreferrer";
  link.target = "_blank";
  return link;
}

function render(vm) {
  const out = $("result");
  out.replaceChildren();
  out.className = vm.valid ? "result valid" : "result invalid";
  out.append(el("h2", null, vm.title), el("p", "summary", vm.summary));
  renderDetails(out, vm);
  out.append(el("p", "limitation", vm.limitation), contractLink(vm.contractLink));
  out.hidden = false;
}

function renderBatch(bvm) {
  const out = $("result");
  out.replaceChildren();
  out.className = bvm.valid ? "result valid" : "result invalid";
  out.append(el("h2", null, bvm.title), el("p", "summary", bvm.summary));
  const list = el("div", "batch");
  for (const row of bvm.rows) {
    const item = el("details", row.valid ? "row ok" : "row fail");
    const summary = el("summary");
    summary.append(el("span", "badge", row.valid ? "VALID" : row.title.replace(/^NOT VALID: /, "")), el("span", "mono name", row.name), el("span", "line", row.line));
    item.append(summary);
    if (row.vm) renderDetails(item, row.vm);
    list.append(item);
  }
  out.append(list);
  const first = bvm.rows.find((r) => r.vm)?.vm;
  if (first) out.append(el("p", "limitation", first.limitation), contractLink(first.contractLink));
  out.hidden = false;
}

function showError(message) {
  const out = $("result");
  out.replaceChildren(el("h2", null, "Could not check this file"), el("p", "summary", message));
  out.className = "result invalid";
  out.hidden = false;
}

function reader() {
  return createChainReader(sdk, {
    // Several endpoints (separated by spaces, commas or new lines) are tried in order.
    rpcUrls: $("rpc").value.split(/[\s,]+/).filter(Boolean),
    contractId: $("contract").value.trim(),
    networkPassphrase: TESTNET.networkPassphrase,
    horizonUrl: $("horizon").value.trim() || TESTNET.horizonUrl,
  });
}

function renderEvidence(evm) {
  const out = $("result");
  out.replaceChildren();
  out.className = evm.valid ? "result valid" : "result invalid";
  out.append(el("h2", null, evm.title), el("p", "summary", evm.summary));
  const checks = el("ul", "checks");
  for (const c of evm.checks) checks.append(el("li", c.ok ? "ok" : "fail", `${c.ok ? "✓" : "✗"} ${c.text}`));
  out.append(checks);
  const dl = el("dl");
  for (const [k, v] of evm.details) dl.append(el("dt", null, k), el("dd", "mono", v));
  out.append(dl);
  if (evm.package) {
    out.append(el("h3", null, `Package: ${evm.package.title}`));
    renderDetails(out, evm.package);
    out.append(el("p", "limitation", evm.package.limitation), contractLink(evm.package.contractLink));
  }
  out.hidden = false;
}

function renderArchive(avm) {
  const out = $("result");
  out.replaceChildren();
  out.className = avm.valid ? "result valid" : "result invalid";
  out.append(el("h2", null, avm.title), el("p", "summary", avm.summary));
  if (avm.sha256) out.append(el("p", "mono", `Archive SHA-256 ${avm.sha256}`));
  const checks = el("ul", "checks");
  for (const c of avm.checks) checks.append(el("li", c.ok ? "ok" : "fail", `${c.ok ? "✓" : "✗"} ${c.text}`));
  out.append(checks);
  const list = (title, rows) => {
    if (!rows.length) return;
    out.append(el("h3", null, title));
    const ol = el("ul", "checks");
    for (const r of rows) {
      const li = el("li", r.status === "CONFIRMED" ? "ok" : "fail", `${r.status} ${r.text}`);
      if (r.hash) li.append(el("span", "mono hash", r.hash));
      ol.append(li);
    }
    out.append(ol);
  };
  list(`References: ${avm.counts.CONFIRMED} confirmed, ${avm.counts.UNCONFIRMED} unconfirmed, ${avm.counts.REJECTED} rejected`, avm.references);
  if (avm.summaryCounts) list(`Provenance per version: ${avm.summaryCounts.CONFIRMED} confirmed, ${avm.summaryCounts.UNCONFIRMED} unconfirmed, ${avm.summaryCounts.GAP} gap`, avm.versions);
  out.append(el("p", "limitation", "Archive provenance records where a reference came from. Only an archive you pinned (your own capture) or the network's own copy confirms one."));
  out.hidden = false;
}

async function handle(fileList) {
  const list = Array.from(fileList ?? []);
  if (!list.length) return;
  $("status").textContent = `Checking ${list.length === 1 ? list[0].name : `${list.length} files`} against Stellar Testnet…`;
  $("result").hidden = true;
  try {
    const files = [];
    for (const f of list) files.push({ name: f.name, text: await f.text() });
    const pins = $("pins").value.split(/[\s,]+/).filter(Boolean);
    const r = await checkFiles(sdk, files, reader(), { networkPassphrase: TESTNET.networkPassphrase, trustedSha256: pins });
    if (r.kind === "error") showError(r.message);
    else if (r.kind === "package") render(viewModel(r.result, undefined, expectedHash));
    else if (r.kind === "evidence") renderEvidence(evidenceViewModel(r.result));
    else if (r.kind === "archive") renderArchive(archiveViewModel(r.result));
    else renderBatch(batchViewModel(r.result));
  } catch (e) {
    showError(`Soroban RPC could not be reached or returned an error: ${e.message}`);
  } finally {
    $("status").textContent = "";
  }
}

$("file").addEventListener("change", (e) => handle(e.target.files));
const drop = $("drop");
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("over");
  handle(e.dataTransfer.files);
});
