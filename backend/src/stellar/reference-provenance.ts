/**
 * Reference provenance: what a reviewer can rely on about an attested version's
 * transaction reference (its transaction hash), shown as one of three states.
 *
 * - CONFIRMED: the hash was confirmed, with one of four sources:
 *   SUBMISSION (the result of a submit through TUGMA), RPC_EVENT (the Attested
 *   event at the ledger the contract stored, read from retained RPC events),
 *   TRUSTED_CAPTURE (an archive whose SHA-256 the operator pinned, checked
 *   against its envelope and call result) or CORROBORATED_IMPORT (any other
 *   archive, once a configured RPC or Horizon endpoint returned the same
 *   transaction and it passed the same checks).
 * - UNCONFIRMED: a hash is recorded but nothing has confirmed it yet: it predates
 *   provenance tracking, the network showed a different transaction, or it is an
 *   imported candidate (source IMPORT) that no endpoint has corroborated.
 * - GAP: the version is on-chain but no transaction hash could be found, because
 *   the RPC no longer holds events for that ledger. The ledger still locates it.
 *
 * The contract state itself (version, hash, ledger, signers) is read from chain
 * either way; provenance only concerns the transaction reference.
 */
export type ReferenceSource = 'SUBMISSION' | 'RPC_EVENT' | 'TRUSTED_CAPTURE' | 'CORROBORATED_IMPORT' | 'IMPORT';
export type ReferenceStatus = 'CONFIRMED' | 'UNCONFIRMED' | 'GAP';

export type Provenance = {
  status: ReferenceStatus;
  source: ReferenceSource | null;
  confirmed_at: string | null;
  note: string | null;
  /** Where an archived reference came from; null for submissions and RPC events. */
  archive: { import_id: string | null; sha256: string | null; event_id: string | null; corroborated_by: string | null } | null;
};

type Row = {
  transaction_hash: string | null;
  ledger: number;
  reference_source?: string | null;
  reference_confirmed_at?: Date | null;
  reference_note?: string | null;
  reference_import_id?: string | null;
  reference_archive_sha256?: string | null;
  reference_event_id?: string | null;
  reference_corroborated_by?: string | null;
};

const SOURCES: ReferenceSource[] = ['SUBMISSION', 'RPC_EVENT', 'TRUSTED_CAPTURE', 'CORROBORATED_IMPORT', 'IMPORT'];
/** Sources that can confirm a reference. An IMPORT is a candidate only, whatever else is set. */
export const CONFIRMING_SOURCES: ReferenceSource[] = ['SUBMISSION', 'RPC_EVENT', 'TRUSTED_CAPTURE', 'CORROBORATED_IMPORT'];

function archiveOf(row: Row): Provenance['archive'] {
  if (!row.reference_archive_sha256 && !row.reference_import_id) return null;
  return {
    import_id: row.reference_import_id ?? null,
    sha256: row.reference_archive_sha256 ?? null,
    event_id: row.reference_event_id ?? null,
    corroborated_by: row.reference_corroborated_by ?? null,
  };
}

export function referenceProvenance(row: Row): Provenance {
  const source = SOURCES.includes(row.reference_source as ReferenceSource) ? (row.reference_source as ReferenceSource) : null;
  const archive = archiveOf(row);
  if (!row.transaction_hash) {
    return {
      status: 'GAP', source: null, confirmed_at: null, archive: null,
      note: row.reference_note ?? `No transaction hash: the RPC no longer holds events for ledger ${row.ledger}. The ledger still locates this version.`,
    };
  }
  if (source && CONFIRMING_SOURCES.includes(source) && row.reference_confirmed_at) {
    return { status: 'CONFIRMED', source, confirmed_at: row.reference_confirmed_at.toISOString(), note: null, archive };
  }
  return {
    status: 'UNCONFIRMED', source, confirmed_at: null, archive,
    note: row.reference_note ?? (source === 'IMPORT'
      ? 'Imported candidate: no configured RPC or Horizon endpoint has corroborated it yet.'
      : 'Recorded before provenance was tracked. Sync from chain to corroborate it.'),
  };
}

/** How many versions of a package are in each state. */
export function provenanceSummary(rows: Row[]): Record<ReferenceStatus, number> {
  const summary: Record<ReferenceStatus, number> = { CONFIRMED: 0, UNCONFIRMED: 0, GAP: 0 };
  for (const r of rows) summary[referenceProvenance(r).status] += 1;
  return summary;
}
