import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkReference, REJECT } from './reference-check';

// Shared with the collector's tests: references from the published archive,
// each changed in one way, and the code both checkers must refuse them with.
const DOCS = join(__dirname, '..', '..', '..', 'docs', 'events', 'references');
const fixtures = JSON.parse(readFileSync(join(DOCS, 'fixtures.json'), 'utf8'));
const archived = readFileSync(join(DOCS, 'v1.0.0', 'references.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const network = { networkPassphrase: fixtures.network_passphrase, contractId: fixtures.contract_id };

describe('checkReference', () => {
  it('accepts every reference of the published archive for its own version', () => {
    expect(archived).toHaveLength(7);
    for (const v of fixtures.valid) {
      const ref = archived.find((r) => r.transaction_hash === v.transaction_hash);
      expect(checkReference(ref, network, v.expected)).toMatchObject({ ok: true });
    }
  });

  type Case = { name: string; code: string; reference: Parameters<typeof checkReference>[0]; expected: Parameters<typeof checkReference>[2] };
  it.each((fixtures.cases as Case[]).map((c) => [c.name, c] as [string, Case]))('refuses %s with the shared code', (_name, c) => {
    expect(checkReference(c.reference, network, c.expected).code).toBe(c.code);
  });

  it('refuses the same reference checked on another network or contract', () => {
    const ref = archived[0];
    expect(checkReference(ref, { ...network, networkPassphrase: 'Public Global Stellar Network ; September 2015' }).code).toBe(REJECT.WRONG_NETWORK);
    expect(checkReference(ref, { ...network, contractId: 'CC734HZAIWGKKFFD5CZNY73EC3YJJZYDK6IJQQLCZUOSD34U3SY33ZTH' }).code).toBe(REJECT.WRONG_CONTRACT);
  });
});
