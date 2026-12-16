#!/usr/bin/env node
/**
 * Makes real events on Stellar Testnet for the collector to collect.
 *
 * Deploys the registry WASM the public TUGMA contract runs as a separate
 * contract, with keys that exist only in this process's memory and are gone
 * when it ends. Then it authorizes signers, attests new synthetic packages,
 * countersigns them, attests one again and removes a signer. It writes the
 * packages and a list of every transaction it sent, for checking the
 * collector's archive against.
 *
 *   node capture/create-events.js --run week-1 --out ../docs/events/week-1
 *
 * Only this script signs anything. The collector never does.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Address, BASE_FEE, Contract, Keypair, nativeToScVal, Operation, rpc, scValToNative, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { TESTNET } from "../src/config.js";
import { syntheticPackage } from "./synthetic-packages.js";

const WASM_HASH = "90e859d243cb53174b1dfe94ec8d0d36ebc1db16f3d2eacd9b3939f60143d948";
const { values } = parseArgs({ options: { run: { type: "string" }, out: { type: "string" }, packages: { type: "string", default: "6" } } });
const COUNT = Number(values.packages);
if (!values.run || !values.out || !Number.isInteger(COUNT) || COUNT < 1 || COUNT > 28) throw new Error("Usage: create-events.js --run NAME --out DIR [--packages 1..28]");

const server = new rpc.Server(TESTNET.rpcUrl);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function retry(fn, attempts = 5) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= attempts) throw e;
      await sleep(1500 * i);
    }
  }
}

/** A new wallet with Testnet's play money. */
async function wallet() {
  const kp = Keypair.random();
  await retry(async () => {
    const r = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
    if (!r.ok && !(await r.text()).includes("op_already_exists")) throw new Error(`Friendbot answered ${r.status}`);
  });
  return kp;
}

const transactions = [];
async function send(kp, operation, expects) {
  const account = await retry(() => server.getAccount(kp.publicKey()));
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: TESTNET.networkPassphrase }).addOperation(operation).setTimeout(120).build();
  const prepared = await retry(() => server.prepareTransaction(tx));
  prepared.sign(kp);
  const sent = await server.sendTransaction(prepared);
  const done = await server.pollTransaction(sent.hash, { attempts: 60, sleepStrategy: () => 1000 });
  if (done.status !== "SUCCESS") throw new Error(`Transaction ${sent.hash} ended ${done.status}`);
  transactions.push({ hash: sent.hash, ledger: done.ledger, expects });
  console.log(`ledger ${done.ledger}  ${expects ? `${expects.type}${expects.package_id ? ` ${expects.package_id} v${expects.version}` : ""}` : "deploy"}  ${sent.hash}`);
  return done.returnValue ? scValToNative(done.returnValue) : null;
}

const S = (v) => nativeToScVal(v, { type: "string" });
const A = (v) => new Address(v).toScVal();

const [admin, attester, countersigner] = [await wallet(), await wallet(), await wallet()];
const contractId = String(
  await send(
    admin,
    Operation.createCustomContract({ address: new Address(admin.publicKey()), wasmHash: Buffer.from(WASM_HASH, "hex"), salt: randomBytes(32), constructorArgs: [A(admin.publicKey())] }),
    null,
  ),
);
const contract = new Contract(contractId);
const org = `org_${randomBytes(16).toString("hex")}`;

const signer = (kp, authorized) =>
  send(admin, contract.call(authorized ? "add_signer" : "remove_signer", S(org), A(kp.publicKey())), { type: "signer_changed", org, signer: kp.publicKey(), authorized });
async function attest(p) {
  const args = [A(attester.publicKey()), S(org), S(p.package_id), S(p.period_start), S(p.period_end), xdr.ScVal.scvBytes(Buffer.from(p.canonical_hash, "hex"))];
  const version = p.version;
  const got = await send(attester, contract.call("attest", ...args), { type: "attested", org, package_id: p.package_id, version, hash: p.canonical_hash, attester: attester.publicKey() });
  if (Number(got) !== version) throw new Error(`${p.package_id} became version ${got}, not ${version}`);
}
const countersign = ({ package_id, version }) =>
  send(countersigner, contract.call("countersign", A(countersigner.publicKey()), S(org), S(package_id), nativeToScVal(version, { type: "u32" })), {
    type: "countersigned",
    org,
    package_id,
    version,
    verifier: countersigner.publicKey(),
  });

const make = (n, revision = 1) => ({
  version: revision,
  ...syntheticPackage({ org, run: values.run, day: `2026-02-${String(n).padStart(2, "0")}`, contractId, networkPassphrase: TESTNET.networkPassphrase, revision }),
});

await signer(attester, true);
await signer(countersigner, true);
const packages = Array.from({ length: COUNT }, (_, i) => make(i + 1));
for (const p of packages) {
  await attest(p);
  await countersign(p);
}
// The first package again, with more evidence: the contract appends a version.
const revised = make(1, 2);
await attest(revised);
await countersign(revised);
await signer(countersigner, false);

mkdirSync(join(values.out, "packages"), { recursive: true });
for (const { version, ...p } of [...packages, revised]) {
  writeFileSync(join(values.out, "packages", `${p.package_id}${version > 1 ? `-v${version}` : ""}.json`), `${JSON.stringify(p, null, 2)}\n`);
}
const record = {
  run: values.run,
  synthetic: true,
  created_at: new Date().toISOString(),
  network_passphrase: TESTNET.networkPassphrase,
  contract_id: contractId,
  wasm_hash: WASM_HASH,
  org,
  wallets: { admin: admin.publicKey(), attester: attester.publicKey(), countersigner: countersigner.publicKey() },
  deployed_ledger: transactions[0].ledger,
  packages: COUNT,
  transactions,
};
writeFileSync(join(values.out, "transactions.json"), `${JSON.stringify(record, null, 2)}\n`);
console.log(`\n${COUNT} packages, ${transactions.length - 1} events expected, from ledger ${record.deployed_ledger}\ncontract ${contractId}`);
