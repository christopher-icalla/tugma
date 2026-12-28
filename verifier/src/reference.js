/**
 * Transaction references (format tugma.reference v1): the claim that one
 * transaction attested one version of a package, with what is needed to check
 * that claim offline: the Attested event's XDR and the transaction's envelope
 * and result.
 *
 * The checks are the collector's (collector/src/reference.js) and the API's
 * (backend/src/stellar/reference-check.ts), run against the same fixtures
 * (docs/events/references/fixtures.json). The Stellar SDK is passed in and
 * hashing uses Web Crypto, so this runs in browsers too.
 *
 * None of this shows that a result is the network's: a result can be made up.
 * That is why a reference is only confirmed when it comes from a trusted
 * capture or the network returns the same transaction (see provenance.js).
 */
import { base64ToBytes, concat, sha256Bytes, toHex, u32 } from "./bytes.js";
import { decodeEvent } from "./event.js";

export const REFERENCE_FORMAT = "tugma.reference";
export const REFERENCE_FORMAT_VERSION = 1;

/** Why a reference was refused. Stable codes shared with the collector and the API. */
export const REJECT = Object.freeze({
  WRONG_NETWORK: "WRONG_NETWORK",
  WRONG_CONTRACT: "WRONG_CONTRACT",
  PACKAGE_MISMATCH: "PACKAGE_MISMATCH",
  HASH_MISMATCH: "HASH_MISMATCH",
  LEDGER_MISMATCH: "LEDGER_MISMATCH",
  EVENT_MISMATCH: "EVENT_MISMATCH",
  MISSING_TRANSACTION: "MISSING_TRANSACTION",
  ENVELOPE_CHANGED: "ENVELOPE_CHANGED",
  ENVELOPE_MISMATCH: "ENVELOPE_MISMATCH",
  NOT_SUCCESSFUL: "NOT_SUCCESSFUL",
  CALL_METADATA_MISMATCH: "CALL_METADATA_MISMATCH",
  MALFORMED: "MALFORMED",
});

const HEX64 = /^[0-9a-f]{64}$/;
const json = (value) => JSON.parse(JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

/** The transaction hash an envelope has on a network. */
export function envelopeHash(sdk, envelopeXdr, networkPassphrase) {
  return toHex(sdk.TransactionBuilder.fromXDR(envelopeXdr, networkPassphrase).hash());
}

/** The single invoke_contract call in an envelope (fee-bumped or not), else null. */
export function contractCall(sdk, envelopeXdr) {
  const env = json(sdk.xdr.TransactionEnvelope.fromXDR(envelopeXdr, "base64"));
  const tx = env.tx?.tx ?? env.tx_fee_bump?.tx?.inner_tx?.tx?.tx ?? null;
  if (!tx || !Array.isArray(tx.operations) || tx.operations.length !== 1) return null;
  const call = tx.operations[0]?.body?.invoke_host_function?.host_function?.invoke_contract;
  if (!call) return null;
  return { contract: call.contract_address, fn: call.function_name, args: call.args ?? [] };
}

/** The SHA-256 a successful invoke_host_function result holds, or null. */
export function successHash(sdk, resultXdr) {
  const res = json(sdk.xdr.TransactionResult.fromXDR(resultXdr, "base64")).result ?? {};
  const inner = res.tx_success ?? res.tx_fee_bump_inner_success?.result?.result?.tx_success ?? null;
  if (!Array.isArray(inner) || inner.length !== 1) return null;
  return inner[0]?.op_inner?.invoke_host_function?.success ?? null;
}

/**
 * What successHash must be for an attest call that returned version and
 * emitted exactly this one Attested event (InvokeHostFunctionSuccessPreImage,
 * written out from the event's own XDR so nothing is re-encoded).
 */
export async function expectedSuccessHash(sdk, { contractId, version, topicsXdr, valueXdr }) {
  const topics = topicsXdr.map(base64ToBytes);
  const preimage = concat([
    u32(3), u32(version), // returnValue: ScVal u32
    u32(1), // one event
    u32(0), // ext v0
    u32(1), Uint8Array.from(sdk.StrKey.decodeContract(contractId)), // contractId present
    u32(1), // ContractEventType contract
    u32(0), // body v0
    u32(topics.length), ...topics,
    base64ToBytes(valueXdr),
  ]);
  return sha256Bytes(preimage);
}

const argText = (a) => (a && typeof a.string === "string" ? a.string : null);
const argAddress = (a) => (a && typeof a.address === "string" ? a.address : null);
const argBytes = (a) => (a && typeof a.bytes === "string" ? a.bytes.toLowerCase() : null);

/**
 * Checks one reference offline. expected is what the contract holds for the
 * version (org, package_id, version, canonical_hash, ledger); without it the
 * reference is checked only against itself.
 *
 * @returns {Promise<{ ok: boolean, code: string | null, detail: string }>}
 */
export async function checkReference(sdk, ref, { networkPassphrase, contractId }, expected = null) {
  const fail = (code, detail) => ({ ok: false, code, detail });
  try {
    if (!ref || typeof ref !== "object") return fail(REJECT.MALFORMED, "not a reference object");
    if (ref.network_passphrase !== networkPassphrase) return fail(REJECT.WRONG_NETWORK, `made on "${ref.network_passphrase}", not "${networkPassphrase}"`);
    if (ref.contract_id !== contractId) return fail(REJECT.WRONG_CONTRACT, `names contract ${ref.contract_id}, not ${contractId}`);
    if (!HEX64.test(ref.transaction_hash ?? "") || !HEX64.test(ref.canonical_hash ?? "")) return fail(REJECT.MALFORMED, "transaction_hash and canonical_hash must be 64 lowercase hex characters");
    if (!Number.isInteger(ref.version) || ref.version < 1 || !Number.isInteger(ref.ledger) || ref.ledger < 1) return fail(REJECT.MALFORMED, "version and ledger must be positive whole numbers");

    if (expected) {
      if (ref.org !== expected.org || ref.package_id !== expected.package_id || ref.version !== expected.version) {
        return fail(REJECT.PACKAGE_MISMATCH, `is for ${ref.org}/${ref.package_id} v${ref.version}, not ${expected.org}/${expected.package_id} v${expected.version}`);
      }
      if (ref.canonical_hash !== expected.canonical_hash) return fail(REJECT.HASH_MISMATCH, `names canonical hash ${ref.canonical_hash}; the contract holds ${expected.canonical_hash}`);
      if (ref.ledger !== expected.ledger) return fail(REJECT.LEDGER_MISMATCH, `names ledger ${ref.ledger}; the contract stored ${expected.ledger}`);
    }

    const ev = decodeEvent(sdk, ref.event?.topics_xdr ?? [], ref.event?.value_xdr ?? "");
    if (ev.type !== "attested" || ev.error) return fail(REJECT.EVENT_MISMATCH, `the event is not an Attested event (${ev.error ?? ev.type})`);
    if (ev.topics.org !== ref.org || ev.topics.package_id !== ref.package_id || ev.data.version !== ref.version || ev.data.hash !== ref.canonical_hash) {
      return fail(REJECT.EVENT_MISMATCH, "the event's organization, package, version or hash differs from the reference's");
    }

    const t = ref.transaction;
    if (!t || typeof t.envelope_xdr !== "string" || typeof t.result_xdr !== "string") return fail(REJECT.MISSING_TRANSACTION, "no transaction envelope and result to check");
    let hash;
    try {
      hash = envelopeHash(sdk, t.envelope_xdr, networkPassphrase);
    } catch (e) {
      return fail(REJECT.ENVELOPE_CHANGED, `the envelope doesn't parse: ${e.message}`);
    }
    if (hash !== ref.transaction_hash) return fail(REJECT.ENVELOPE_CHANGED, `the envelope hashes to ${hash}, not ${ref.transaction_hash}`);

    const call = contractCall(sdk, t.envelope_xdr);
    if (!call || call.contract !== contractId || call.fn !== "attest" || call.args.length !== 6) {
      return fail(REJECT.ENVELOPE_MISMATCH, "the envelope is not a single attest call on the contract");
    }
    const [attester, org, pkg, , , canonical] = call.args;
    if (argAddress(attester) !== ev.data.attester || argText(org) !== ref.org || argText(pkg) !== ref.package_id || argBytes(canonical) !== ref.canonical_hash) {
      return fail(REJECT.ENVELOPE_MISMATCH, "the attest call's attester, organization, package or hash differs from the event's");
    }

    if (t.successful !== true) return fail(REJECT.NOT_SUCCESSFUL, "the transaction is not marked successful");
    const got = successHash(sdk, t.result_xdr);
    if (!got) return fail(REJECT.NOT_SUCCESSFUL, "the result is not a successful contract call");
    const want = await expectedSuccessHash(sdk, { contractId, version: ref.version, topicsXdr: ref.event.topics_xdr, valueXdr: ref.event.value_xdr });
    if (got !== want) return fail(REJECT.CALL_METADATA_MISMATCH, "the call's result doesn't commit to this version and Attested event");
    if (t.ledger !== ref.ledger) return fail(REJECT.LEDGER_MISMATCH, `the transaction is in ledger ${t.ledger}, the reference says ${ref.ledger}`);

    return { ok: true, code: null, detail: `transaction ${ref.transaction_hash} attested ${ref.package_id} v${ref.version} in ledger ${ref.ledger}` };
  } catch (e) {
    return fail(REJECT.MALFORMED, e.message);
  }
}
