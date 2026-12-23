import { provenanceSummary, referenceProvenance } from './reference-provenance';

const hash = 'f1'.repeat(32);
const at = new Date('2026-12-18T02:00:00Z');

describe('reference provenance', () => {
  it('confirms a hash recorded from a confirmed submit', () => {
    expect(referenceProvenance({ transaction_hash: hash, ledger: 100, reference_source: 'SUBMISSION', reference_confirmed_at: at }))
      .toEqual({ status: 'CONFIRMED', source: 'SUBMISSION', confirmed_at: at.toISOString(), note: null, archive: null });
  });

  it('confirms a hash recovered from the Attested event', () => {
    expect(referenceProvenance({ transaction_hash: hash, ledger: 100, reference_source: 'RPC_EVENT', reference_confirmed_at: at }))
      .toMatchObject({ status: 'CONFIRMED', source: 'RPC_EVENT' });
  });

  it('leaves a hash with no recorded source unconfirmed, and says how to corroborate it', () => {
    const p = referenceProvenance({ transaction_hash: hash, ledger: 100 });
    expect(p).toMatchObject({ status: 'UNCONFIRMED', source: null, confirmed_at: null });
    expect(p.note).toMatch(/Sync from chain/);
  });

  it('keeps a recorded conflict as the reason a reference is unconfirmed', () => {
    const p = referenceProvenance({ transaction_hash: hash, ledger: 100, reference_note: 'The Attested event shows transaction ab12….' });
    expect(p).toMatchObject({ status: 'UNCONFIRMED', note: 'The Attested event shows transaction ab12….' });
  });

  it('does not confirm a source without a confirmation time, or an unknown source', () => {
    expect(referenceProvenance({ transaction_hash: hash, ledger: 100, reference_source: 'SUBMISSION', reference_confirmed_at: null }).status).toBe('UNCONFIRMED');
    const unknown = referenceProvenance({ transaction_hash: hash, ledger: 100, reference_source: 'ARCHIVE', reference_confirmed_at: at });
    expect(unknown).toMatchObject({ status: 'UNCONFIRMED', source: null });
  });

  it('confirms a trusted capture and a corroborated import, with their archive', () => {
    const archived = { reference_import_id: 'imp-1', reference_archive_sha256: 'aa'.repeat(32), reference_event_id: '0026956288491606016-0000000000' };
    expect(referenceProvenance({ transaction_hash: hash, ledger: 100, reference_source: 'TRUSTED_CAPTURE', reference_confirmed_at: at, ...archived }))
      .toMatchObject({ status: 'CONFIRMED', source: 'TRUSTED_CAPTURE', archive: { import_id: 'imp-1', sha256: 'aa'.repeat(32), corroborated_by: null } });
    expect(referenceProvenance({ transaction_hash: hash, ledger: 100, reference_source: 'CORROBORATED_IMPORT', reference_confirmed_at: at, ...archived, reference_corroborated_by: 'https://horizon-testnet.stellar.org' }))
      .toMatchObject({ status: 'CONFIRMED', source: 'CORROBORATED_IMPORT', archive: { corroborated_by: 'https://horizon-testnet.stellar.org' } });
  });

  it('never confirms an imported candidate, even with a confirmation time', () => {
    const p = referenceProvenance({ transaction_hash: hash, ledger: 100, reference_source: 'IMPORT', reference_confirmed_at: at, reference_archive_sha256: 'bb'.repeat(32) });
    expect(p).toMatchObject({ status: 'UNCONFIRMED', source: 'IMPORT', archive: { sha256: 'bb'.repeat(32) } });
    expect(p.note).toMatch(/corroborated/);
  });

  it('reports a coverage gap when no hash could be found, naming the ledger', () => {
    const p = referenceProvenance({ transaction_hash: null, ledger: 4242, reference_source: 'RPC_EVENT', reference_confirmed_at: at });
    expect(p).toMatchObject({ status: 'GAP', source: null, confirmed_at: null });
    expect(p.note).toMatch(/ledger 4242/);
  });

  it('counts versions per state', () => {
    expect(provenanceSummary([
      { transaction_hash: hash, ledger: 1, reference_source: 'SUBMISSION', reference_confirmed_at: at },
      { transaction_hash: hash, ledger: 2 },
      { transaction_hash: null, ledger: 3 },
      { transaction_hash: null, ledger: 4 },
    ])).toEqual({ CONFIRMED: 1, UNCONFIRMED: 1, GAP: 2 });
  });
});
