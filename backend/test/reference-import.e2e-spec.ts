// Archive-based reference recovery (Sprint 2, D2) against the real references of
// the separate Testnet contract's synthetic packages (docs/events/references/v1.0.0).
// The contract and the pinned checksum are set before the app reads its config.
process.env.STELLAR_CONTRACT_ID = 'CDAAGUZXRMOUR5DUQ7OIZRPTIQIGXEMYE7IIX6NUSO4SWIYAWJWML6I3';
process.env.STELLAR_TRUSTED_ARCHIVE_SHA256 = 'f1405220a046a9a54ad3e0486f77972f9cef1ecb20feb24077940a95743238cb';

import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { DEMO_ORG_ID } from '../src/config';
import { configureApp } from '../src/main';
import { PrismaService } from '../src/prisma.service';
import { SeedService } from '../src/seed/seed.service';
import { SorobanService } from '../src/stellar/soroban.service';
import { FakeSoroban } from './fake-soroban';

const DOCS = join(__dirname, '..', '..', 'docs');
const read = (...p: string[]) => readFileSync(join(DOCS, ...p), 'utf8');
const REFS_DATA = read('events', 'references', 'v1.0.0', 'references.jsonl');
const REFS_MANIFEST = JSON.parse(read('events', 'references', 'v1.0.0', 'manifest.json'));
const EVENTS_DATA = read('events', 'v1.0.0', 'events.jsonl');
const EVENTS_MANIFEST = JSON.parse(read('events', 'v1.0.0', 'manifest.json'));
const FIXTURES = JSON.parse(read('events', 'references', 'fixtures.json'));
const EXPECTED = JSON.parse(read('validation', 'reference-recovery', 'expected.json'));
const REFS = REFS_DATA.trim().split('\n').map((l) => JSON.parse(l));
const CHAIN_ORG = REFS[0].org as string;
const ATTESTER = 'GAUZNNA63ISAEWGCN672U3HHF4FLIX6JH7FGJPXT3UH5PDTOTDSPY5PR';
const PACKAGES = [...new Set(REFS.map((r) => r.package_id as string))];
/** The same references in another order: identical claims, a checksum nobody pinned. */
const UNPINNED = `${REFS_DATA.trim().split('\n').reverse().join('\n')}\n`;
const lines = (refs: unknown[]) => refs.map((r) => `${JSON.stringify(r)}\n`).join('');

let app: NestExpressApplication;
let soroban: FakeSoroban;
let prisma: PrismaService;
const agents: Record<string, request.Agent> = {};

const importArchive = (data: string, manifest = REFS_MANIFEST, who = 'compliance') =>
  agents[who].post('/api/stellar/reference-imports').send({ manifest, data });
const row = (pkg: string, version = 1) => prisma.stellarAttestation.findFirstOrThrow({ where: { evidence_package_id: pkg, version } });
const toGap = (pkgs: string[]) =>
  prisma.stellarAttestation.updateMany({
    where: { evidence_package_id: { in: pkgs } },
    data: { transaction_hash: null, reference_source: null, reference_confirmed_at: null, reference_note: null, reference_import_id: null, reference_archive_sha256: null, reference_event_id: null, reference_corroborated_by: null },
  });
const holdOnNetwork = (refs: typeof REFS, patch: Record<string, unknown> = {}) => {
  for (const r of refs) soroban.networkTransactions.set(r.transaction_hash, { ...r.transaction, ...patch, endpoint: 'https://horizon-testnet.stellar.org' });
};

beforeAll(async () => {
  soroban = new FakeSoroban();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(SorobanService).useValue(soroban).compile();
  app = configureApp(moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false }));
  await app.init();
  await app.get(SeedService).run();
  prisma = app.get(PrismaService);
  for (const role of ['compliance', 'auditor']) {
    const agent = request.agent(app.getHttpServer());
    expect((await agent.post('/api/auth/login').send({ email: `${role}@tugmademo.ph`, password: process.env.DEMO_USER_PASSWORD })).status).toBe(200);
    agents[role] = agent;
  }

  // The demonstration organization stands in for the archive's synthetic one.
  await prisma.organization.update({ where: { id: DEMO_ORG_ID }, data: { chain_org_id: CHAIN_ORG } });
  for (const pkg of PACKAGES) {
    const latest = REFS.filter((r) => r.package_id === pkg).sort((a, b) => b.version - a.version)[0];
    const day = pkg.slice(4, 14);
    await prisma.evidencePackage.upsert({
      where: { id: pkg }, update: {},
      create: {
        id: pkg, organization_id: DEMO_ORG_ID, name: `Synthetic package ${day}`, period_start: day, period_end: day,
        controls_count: 0, transactions_count: 0, exceptions_count: 0, evidence_count: 0, completeness_score: 100,
        canonical_hash: latest.canonical_hash, generated_at: new Date('2026-12-16T07:00:00Z'), status: 'FINALIZED',
      },
    });
  }
  for (const r of REFS) {
    soroban.putOnChain({
      org: r.org, package_id: r.package_id, version: r.version, hash: r.canonical_hash, period_start: r.package_id.slice(4, 14), period_end: r.package_id.slice(4, 14),
      attester: ATTESTER, attested_at: '2026-12-16T07:08:00.000Z', attested_ledger: r.ledger, verifier: null, verified_at: null,
    });
  }
  // Controlled event unavailability: the RPC holds neither the events nor the transactions.
  soroban.eventsExpired = true;
  for (const pkg of PACKAGES) expect((await agents.compliance.post(`/api/stellar/packages/${pkg}/sync`)).status).toBe(200);
});

afterAll(async () => {
  await app?.close();
});

describe('archive-based reference recovery', () => {
  it('starts with every version on-chain but its transaction reference missing', async () => {
    const rows = await prisma.stellarAttestation.findMany({ where: { evidence_package_id: { in: PACKAGES } } });
    expect(rows).toHaveLength(7);
    expect(rows.every((r) => r.transaction_hash === null)).toBe(true);
  });

  it('rejects wrong-network, wrong-contract, changed-envelope and package/hash mismatches, changing nothing', async () => {
    const pick = (name: string) => FIXTURES.cases.find((c: { name: string }) => c.name === name).reference;
    const names = ['wrong-network', 'wrong-contract', 'changed-envelope', 'swapped-envelope', 'relabelled-package', 'forged-result', 'not-successful'];
    const res = await importArchive(lines(names.map(pick)));
    expect(res.status).toBe(200);
    expect(res.body.import.trusted).toBe(false);
    expect(res.body.results.map((r: { outcome: string; code: string }) => [r.outcome, r.code])).toEqual([
      ['REJECTED', 'WRONG_NETWORK'], ['REJECTED', 'WRONG_CONTRACT'], ['REJECTED', 'ENVELOPE_CHANGED'], ['REJECTED', 'ENVELOPE_CHANGED'],
      ['REJECTED', 'HASH_MISMATCH'], ['REJECTED', 'CALL_METADATA_MISMATCH'], ['REJECTED', 'NOT_SUCCESSFUL'],
    ]);
    const rows = await prisma.stellarAttestation.findMany({ where: { evidence_package_id: { in: PACKAGES } } });
    expect(rows.every((r) => r.transaction_hash === null)).toBe(true);
  });

  it('recovers the 5 expected references from the trusted capture with events unavailable', async () => {
    const res = await importArchive(REFS_DATA);
    expect(res.status).toBe(200);
    expect(res.body.import).toMatchObject({ trusted: true, archive_sha256: process.env.STELLAR_TRUSTED_ARCHIVE_SHA256, archive_version: '1.0.0' });
    expect(res.body.import.summary).toEqual({ RECOVERED: 7 });
    for (const e of EXPECTED.references) {
      const r = await row(e.expected.package_id, e.expected.version);
      expect(r.transaction_hash).toBe(e.transaction_hash);
      expect(r).toMatchObject({ reference_source: 'TRUSTED_CAPTURE', reference_archive_sha256: process.env.STELLAR_TRUSTED_ARCHIVE_SHA256, reference_corroborated_by: null });
    }
    const listed = (await agents.auditor.get('/api/evidence-packages')).body.packages.find((p: { id: string }) => p.id === EXPECTED.references[0].expected.package_id);
    expect(listed.stellar.provenance).toMatchObject({ status: 'CONFIRMED', source: 'TRUSTED_CAPTURE', archive: { import_id: res.body.import.id } });
  });

  it('lets a reviewer inspect a historical reference and its source', async () => {
    const e = EXPECTED.references[0];
    const res = await agents.auditor.get(`/api/stellar/packages/${e.expected.package_id}/references/1`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ transaction_hash: e.transaction_hash, canonical_hash: e.expected.canonical_hash, ledger: e.expected.ledger, provenance: { status: 'CONFIRMED', source: 'TRUSTED_CAPTURE' } });
    expect(res.body.history.some((h: { outcome: string; trusted: boolean }) => h.outcome === 'RECOVERED' && h.trusted)).toBe(true);
    expect((await agents.auditor.get('/api/stellar/reference-imports')).body.imports.length).toBeGreaterThanOrEqual(2);
    // Reviewers read; only roles that attest may import.
    expect((await importArchive(REFS_DATA, REFS_MANIFEST, 'auditor')).status).toBe(403);
  });

  it('preserves a confirmed reference and reports the conflict', async () => {
    const pkg = PACKAGES[1];
    const recorded = 'e'.repeat(64);
    await prisma.stellarAttestation.updateMany({ where: { evidence_package_id: pkg }, data: { transaction_hash: recorded, reference_source: 'SUBMISSION' } });
    const res = await importArchive(REFS_DATA);
    const conflict = res.body.results.find((r: { package_id: string }) => r.package_id === pkg);
    expect(conflict).toMatchObject({ outcome: 'CONFLICT' });
    expect(conflict.detail).toContain(recorded);
    expect(res.body.import.summary).toMatchObject({ ALREADY_CONFIRMED: 6, CONFLICT: 1 });
    expect((await row(pkg)).transaction_hash).toBe(recorded);
    expect(res.body.message).toMatch(/1 conflict/);
  });

  it('keeps an unpinned archive unconfirmed until the network corroborates it', async () => {
    const pkgs = PACKAGES.slice(2);
    await toGap(pkgs);
    const alone = await importArchive(UNPINNED);
    expect(alone.body.import.trusted).toBe(false);
    const candidates = alone.body.results.filter((r: { package_id: string }) => pkgs.includes(r.package_id));
    expect(candidates.every((r: { outcome: string; source: string }) => r.outcome === 'CANDIDATE' && r.source === 'IMPORT')).toBe(true);
    const listed = (await agents.auditor.get('/api/evidence-packages')).body.packages.find((p: { id: string }) => p.id === pkgs[0]);
    expect(listed.stellar.provenance).toMatchObject({ status: 'UNCONFIRMED', source: 'IMPORT' });
    expect(listed.stellar.provenance.note).toMatch(/not corroborated/);

    holdOnNetwork(REFS);
    const corroborated = await importArchive(UNPINNED);
    const confirmed = corroborated.body.results.filter((r: { package_id: string }) => pkgs.includes(r.package_id));
    expect(confirmed.every((r: { outcome: string; source: string; corroborated_by: string }) => r.outcome === 'CONFIRMED_EXISTING' && r.source === 'CORROBORATED_IMPORT' && r.corroborated_by === 'https://horizon-testnet.stellar.org')).toBe(true);
    expect(await row(pkgs[0])).toMatchObject({ reference_source: 'CORROBORATED_IMPORT', reference_corroborated_by: 'https://horizon-testnet.stellar.org' });
    soroban.networkTransactions.clear();
  });

  it('rejects an imported claim the network contradicts', async () => {
    const pkg = PACKAGES[2];
    await toGap([pkg]);
    holdOnNetwork(REFS, { successful: false });
    const res = await importArchive(UNPINNED);
    const r = res.body.results.find((x: { package_id: string }) => x.package_id === pkg);
    expect(r).toMatchObject({ outcome: 'REJECTED', code: 'NOT_SUCCESSFUL' });
    expect(r.detail).toMatch(/contradicts/);
    expect((await row(pkg)).transaction_hash).toBeNull();
    soroban.networkTransactions.clear();
  });

  it("recovers from an event archive once each transaction is checked against the network", async () => {
    const pkg = PACKAGES[3];
    await toGap([pkg]);
    holdOnNetwork(REFS);
    const res = await importArchive(EVENTS_DATA, EVENTS_MANIFEST);
    expect(res.body.import).toMatchObject({ archive_format: 'tugma.event-archive', trusted: false });
    expect(res.body.results.find((x: { package_id: string }) => x.package_id === pkg)).toMatchObject({ outcome: 'RECOVERED', source: 'CORROBORATED_IMPORT' });
    soroban.networkTransactions.clear();
  });

  it('says when a version is not synced here yet', async () => {
    const pkg = PACKAGES[5];
    await prisma.stellarAttestation.deleteMany({ where: { evidence_package_id: pkg } });
    const res = await importArchive(REFS_DATA);
    expect(res.body.results.find((x: { package_id: string }) => x.package_id === pkg)).toMatchObject({ outcome: 'NO_LOCAL_VERSION' });
  });

  it('refuses something that is not an archive', async () => {
    expect((await importArchive('{}\n', { format: 'other', format_version: 1 })).status).toBe(400);
    expect((await importArchive('not json\n')).status).toBe(400);
  });
});
