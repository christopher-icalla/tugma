/**
 * Offline checks of an archived transaction reference: the same rules, codes
 * and shared fixtures as the standalone collector (collector/src/reference.js),
 * so a reference the CLI refuses is refused here too.
 *
 * - The envelope hashes, with the network passphrase, to the transaction hash
 *   (a changed envelope, or another network's, fails).
 * - It is a single `attest` call on the contract with the organization,
 *   package and canonical hash of the reference.
 * - Its result is a successful contract call whose success hash commits to the
 *   returned version and to exactly this Attested event
 *   (InvokeHostFunctionSuccessPreImage), so the event belongs to the call.
 *
 * A result can still be made up, which is why only a trusted capture or the
 * network's own copy of the transaction confirms a reference.
 */
import { scValToNative, StrKey, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { createHash } from 'node:crypto';

export const REJECT = {
  WRONG_NETWORK: 'WRONG_NETWORK',
  WRONG_CONTRACT: 'WRONG_CONTRACT',
  PACKAGE_MISMATCH: 'PACKAGE_MISMATCH',
  HASH_MISMATCH: 'HASH_MISMATCH',
  LEDGER_MISMATCH: 'LEDGER_MISMATCH',
  EVENT_MISMATCH: 'EVENT_MISMATCH',
  MISSING_TRANSACTION: 'MISSING_TRANSACTION',
  ENVELOPE_CHANGED: 'ENVELOPE_CHANGED',
  ENVELOPE_MISMATCH: 'ENVELOPE_MISMATCH',
  NOT_SUCCESSFUL: 'NOT_SUCCESSFUL',
  CALL_METADATA_MISMATCH: 'CALL_METADATA_MISMATCH',
  MALFORMED: 'MALFORMED',
} as const;
export type RejectCode = (typeof REJECT)[keyof typeof REJECT];

export type ReferenceTransaction = { envelope_xdr: string; result_xdr: string; successful: boolean; ledger: number };

/** One line of a reference archive (collector/schema/reference.v1.schema.json). */
export type ArchivedReference = {
  network_passphrase: string;
  contract_id: string;
  org: string;
  package_id: string;
  version: number;
  canonical_hash: string;
  ledger: number;
  transaction_hash: string;
  event_id: string;
  event: { topics_xdr: string[]; value_xdr: string };
  transaction: ReferenceTransaction | null;
  provenance?: Record<string, unknown>;
};

/** What the contract holds for the version a reference should be for. */
export type ExpectedVersion = { org: string; package_id: string; version: number; canonical_hash: string; ledger: number };

export type CheckResult = { ok: true; code: null; detail: string } | { ok: false; code: RejectCode; detail: string };

const HEX64 = /^[0-9a-f]{64}$/;
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (value: unknown): any => JSON.parse(JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));

export function envelopeHash(envelopeXdr: string, networkPassphrase: string): string {
  return Buffer.from(TransactionBuilder.fromXDR(envelopeXdr, networkPassphrase).hash()).toString('hex');
}

/** The single invoke_contract call in an envelope (fee-bumped or not), else null. */
export function contractCall(envelopeXdr: string): { contract: string; fn: string; args: Record<string, unknown>[] } | null {
  const env = json(xdr.TransactionEnvelope.fromXDR(envelopeXdr, 'base64'));
  const tx = env.tx?.tx ?? env.tx_fee_bump?.tx?.inner_tx?.tx?.tx ?? null;
  if (!tx || !Array.isArray(tx.operations) || tx.operations.length !== 1) return null;
  const call = tx.operations[0]?.body?.invoke_host_function?.host_function?.invoke_contract;
  if (!call) return null;
  return { contract: call.contract_address, fn: call.function_name, args: call.args ?? [] };
}

/** The SHA-256 in a successful invoke_host_function result, or null. */
export function successHash(resultXdr: string): string | null {
  const res = json(xdr.TransactionResult.fromXDR(resultXdr, 'base64')).result ?? {};
  const inner = res.tx_success ?? res.tx_fee_bump_inner_success?.result?.result?.tx_success ?? null;
  if (!Array.isArray(inner) || inner.length !== 1) return null;
  return inner[0]?.op_inner?.invoke_host_function?.success ?? null;
}

/** The success hash of an attest call that returned `version` and emitted only this event, written out from the event's own XDR. */
export function expectedSuccessHash(contractId: string, version: number, topicsXdr: string[], valueXdr: string): string {
  const topics = topicsXdr.map((t) => Buffer.from(t, 'base64'));
  const preimage = Buffer.concat([
    u32(3), u32(version), // returnValue: ScVal u32
    u32(1), // one event
    u32(0), // ext v0
    u32(1), Buffer.from(StrKey.decodeContract(contractId)), // contractId present
    u32(1), // ContractEventType contract
    u32(0), // body v0
    u32(topics.length), ...topics,
    Buffer.from(valueXdr, 'base64'),
  ]);
  return createHash('sha256').update(preimage).digest('hex');
}

/** The organization, package, version, hash and attester of an Attested event, or null if it isn't one. */
export function decodeAttested(topicsXdr: string[], valueXdr: string) {
  try {
    const topics = topicsXdr.map((t) => scValToNative(xdr.ScVal.fromXDR(t, 'base64')));
    if (topics.length !== 3 || topics[0] !== 'attested' || typeof topics[1] !== 'string' || typeof topics[2] !== 'string') return null;
    const data = scValToNative(xdr.ScVal.fromXDR(valueXdr, 'base64')) as Record<string, unknown>;
    if (!data || typeof data !== 'object' || !(data.hash instanceof Uint8Array) || data.hash.length !== 32) return null;
    if (Object.keys(data).sort().join(',') !== 'attester,hash,version') return null;
    return { org: topics[1], package_id: topics[2], version: Number(data.version), hash: Buffer.from(data.hash).toString('hex'), attester: String(data.attester) };
  } catch {
    return null;
  }
}

const argText = (a: Record<string, unknown> | undefined) => (a && typeof a.string === 'string' ? a.string : null);
const argAddress = (a: Record<string, unknown> | undefined) => (a && typeof a.address === 'string' ? a.address : null);
const argBytes = (a: Record<string, unknown> | undefined) => (a && typeof a.bytes === 'string' ? a.bytes.toLowerCase() : null);

/** Checks one reference offline. Without `expected`, only against itself. */
export function checkReference(
  ref: ArchivedReference,
  network: { networkPassphrase: string; contractId: string },
  expected: ExpectedVersion | null = null,
): CheckResult {
  const fail = (code: RejectCode, detail: string): CheckResult => ({ ok: false, code, detail });
  try {
    if (!ref || typeof ref !== 'object') return fail(REJECT.MALFORMED, 'not a reference object');
    if (ref.network_passphrase !== network.networkPassphrase) return fail(REJECT.WRONG_NETWORK, `made on "${ref.network_passphrase}", not "${network.networkPassphrase}"`);
    if (ref.contract_id !== network.contractId) return fail(REJECT.WRONG_CONTRACT, `names contract ${ref.contract_id}, not ${network.contractId}`);
    if (!HEX64.test(ref.transaction_hash ?? '') || !HEX64.test(ref.canonical_hash ?? '')) return fail(REJECT.MALFORMED, 'transaction_hash and canonical_hash must be 64 lowercase hex characters');
    if (!Number.isInteger(ref.version) || ref.version < 1 || !Number.isInteger(ref.ledger) || ref.ledger < 1) return fail(REJECT.MALFORMED, 'version and ledger must be positive whole numbers');

    if (expected) {
      if (ref.org !== expected.org || ref.package_id !== expected.package_id || ref.version !== expected.version) {
        return fail(REJECT.PACKAGE_MISMATCH, `is for ${ref.org}/${ref.package_id} v${ref.version}, not ${expected.org}/${expected.package_id} v${expected.version}`);
      }
      if (ref.canonical_hash !== expected.canonical_hash) return fail(REJECT.HASH_MISMATCH, `names canonical hash ${ref.canonical_hash}; the contract holds ${expected.canonical_hash}`);
      if (ref.ledger !== expected.ledger) return fail(REJECT.LEDGER_MISMATCH, `names ledger ${ref.ledger}; the contract stored ${expected.ledger}`);
    }

    const ev = decodeAttested(ref.event?.topics_xdr ?? [], ref.event?.value_xdr ?? '');
    if (!ev) return fail(REJECT.EVENT_MISMATCH, 'the event is not an Attested event');
    if (ev.org !== ref.org || ev.package_id !== ref.package_id || ev.version !== ref.version || ev.hash !== ref.canonical_hash) {
      return fail(REJECT.EVENT_MISMATCH, "the event's organization, package, version or hash differs from the reference's");
    }

    const t = ref.transaction;
    if (!t || typeof t.envelope_xdr !== 'string' || typeof t.result_xdr !== 'string') return fail(REJECT.MISSING_TRANSACTION, 'no transaction envelope and result to check');
    let hash: string;
    try {
      hash = envelopeHash(t.envelope_xdr, network.networkPassphrase);
    } catch (e) {
      return fail(REJECT.ENVELOPE_CHANGED, `the envelope doesn't parse: ${(e as Error).message}`);
    }
    if (hash !== ref.transaction_hash) return fail(REJECT.ENVELOPE_CHANGED, `the envelope hashes to ${hash}, not ${ref.transaction_hash}`);

    const call = contractCall(t.envelope_xdr);
    if (!call || call.contract !== network.contractId || call.fn !== 'attest' || call.args.length !== 6) {
      return fail(REJECT.ENVELOPE_MISMATCH, 'the envelope is not a single attest call on the contract');
    }
    const [attester, org, pkg, , , canonical] = call.args;
    if (argAddress(attester) !== ev.attester || argText(org) !== ref.org || argText(pkg) !== ref.package_id || argBytes(canonical) !== ref.canonical_hash) {
      return fail(REJECT.ENVELOPE_MISMATCH, "the attest call's attester, organization, package or hash differs from the event's");
    }

    if (t.successful !== true) return fail(REJECT.NOT_SUCCESSFUL, 'the transaction is not marked successful');
    const got = successHash(t.result_xdr);
    if (!got) return fail(REJECT.NOT_SUCCESSFUL, 'the result is not a successful contract call');
    if (got !== expectedSuccessHash(network.contractId, ref.version, ref.event.topics_xdr, ref.event.value_xdr)) {
      return fail(REJECT.CALL_METADATA_MISMATCH, "the call's result doesn't commit to this version and Attested event");
    }
    if (t.ledger !== ref.ledger) return fail(REJECT.LEDGER_MISMATCH, `the transaction is in ledger ${t.ledger}, the reference says ${ref.ledger}`);

    return { ok: true, code: null, detail: `transaction ${ref.transaction_hash} attested ${ref.package_id} v${ref.version} in ledger ${ref.ledger}` };
  } catch (e) {
    return fail(REJECT.MALFORMED, (e as Error).message);
  }
}
