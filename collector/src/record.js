import { canonicalJson, sha256 } from "./canonical.js";
import { decodeEvent } from "./decode.js";
import { parseEventId } from "./event-id.js";

export const EVENT_FORMAT = "tugma.contract-event";
export const EVENT_FORMAT_VERSION = 1;

/** A stored event as a line of the archive (schema/event.v1.schema.json). */
export function toRecord(row, { contractId, networkPassphrase }) {
  const at = parseEventId(row.event_id);
  const { type, topics, data, error } = decodeEvent(row.topics_xdr, row.value_xdr);
  return {
    format: EVENT_FORMAT,
    format_version: EVENT_FORMAT_VERSION,
    event_id: row.event_id,
    network_passphrase: networkPassphrase,
    contract_id: contractId,
    type,
    ledger: row.ledger,
    ledger_closed_at: row.ledger_closed_at,
    transaction: { hash: row.tx_hash, index: at.transaction, operation_index: at.operation },
    topics,
    data,
    decode_error: error,
    raw: { topics_xdr: row.topics_xdr, value_xdr: row.value_xdr },
    provenance: { source_endpoint: row.source_endpoint, captured_at: row.captured_at },
  };
}

/**
 * A hash of what the ledger said, leaving out who captured it and when. Two
 * people who collect the same ledgers on their own get the same one.
 */
export function contentHash(records) {
  return sha256(records.map(({ provenance: _, ...onLedger }) => `${canonicalJson(onLedger)}\n`).join(""));
}
