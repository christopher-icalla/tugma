/**
 * Event ids and page cursors share one form: `<TOID>-<index>`. The TOID (SEP-35)
 * packs the ledger, transaction and operation into 64 bits, so an id comes from
 * where the event is on the ledger. Every RPC gives the same event the same id,
 * which is what makes replays and second providers safe to merge.
 */
const ID = /^(\d{1,19})-(\d{1,10})$/;

/** The index an RPC puts in a cursor once it has read a ledger to its end. */
export const END_OF_LEDGER = 4_294_967_295;

/** @returns {{ ledger: number, transaction: number, operation: number, index: number } | null} null when it has another form */
export function parseEventId(id) {
  const m = ID.exec(String(id ?? ""));
  if (!m) return null;
  const toid = BigInt(m[1]);
  return {
    ledger: Number(toid >> 32n),
    transaction: Number((toid >> 12n) & 0xfffffn),
    operation: Number(toid & 0xfffn),
    index: Number(m[2]),
  };
}

/** The id at a position, zero-padded so that text order is ledger order. */
export function formatEventId({ ledger, transaction = 0, operation = 0, index = 0 }) {
  const toid = (BigInt(ledger) << 32n) | (BigInt(transaction) << 12n) | BigInt(operation);
  return `${String(toid).padStart(19, "0")}-${String(index).padStart(10, "0")}`;
}
