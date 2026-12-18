/**
 * Reference provenance: what a reviewer can rely on about an attested version's
 * transaction reference (its transaction hash), shown as one of three states.
 *
 * - CONFIRMED: the hash was confirmed against the network, either as the result
 *   of a submit through TUGMA or by matching the Attested event at the ledger the
 *   contract stored (organization, package, version and canonical hash agree).
 * - UNCONFIRMED: a hash is recorded but nothing has confirmed it yet: it predates
 *   provenance tracking, or the network showed a different transaction.
 * - GAP: the version is on-chain but no transaction hash could be found, because
 *   the RPC no longer holds events for that ledger. The ledger still locates it.
 *
 * The contract state itself (version, hash, ledger, signers) is read from chain
 * either way; provenance only concerns the transaction reference.
 */
export type ReferenceSource = 'SUBMISSION' | 'RPC_EVENT';
export type ReferenceStatus = 'CONFIRMED' | 'UNCONFIRMED' | 'GAP';

export type Provenance = {
  status: ReferenceStatus;
  source: ReferenceSource | null;
  confirmed_at: string | null;
  note: string | null;
};

type Row = {
  transaction_hash: string | null;
  ledger: number;
  reference_source?: string | null;
  reference_confirmed_at?: Date | null;
  reference_note?: string | null;
};

const SOURCES: ReferenceSource[] = ['SUBMISSION', 'RPC_EVENT'];

export function referenceProvenance(row: Row): Provenance {
  const source = SOURCES.includes(row.reference_source as ReferenceSource) ? (row.reference_source as ReferenceSource) : null;
  if (!row.transaction_hash) {
    return {
      status: 'GAP', source: null, confirmed_at: null,
      note: row.reference_note ?? `No transaction hash: the RPC no longer holds events for ledger ${row.ledger}. The ledger still locates this version.`,
    };
  }
  if (source && row.reference_confirmed_at) {
    return { status: 'CONFIRMED', source, confirmed_at: row.reference_confirmed_at.toISOString(), note: null };
  }
  return {
    status: 'UNCONFIRMED', source, confirmed_at: null,
    note: row.reference_note ?? 'Recorded before provenance was tracked. Sync from chain to corroborate it.',
  };
}

/** How many versions of a package are in each state. */
export function provenanceSummary(rows: Row[]): Record<ReferenceStatus, number> {
  const summary: Record<ReferenceStatus, number> = { CONFIRMED: 0, UNCONFIRMED: 0, GAP: 0 };
  for (const r of rows) summary[referenceProvenance(r).status] += 1;
  return summary;
}
