import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { DEMO_ORG_ID } from '../src/config';
import { configureApp } from '../src/main';
import { PrismaService } from '../src/prisma.service';
import { SchedulerService } from '../src/engine/scheduler.service';
import { SeedService } from '../src/seed/seed.service';
import { SorobanService } from '../src/stellar/soroban.service';
import { FakeSoroban } from './fake-soroban';

const ADMIN = { email: process.env.ADMIN_EMAIL!, password: process.env.ADMIN_PASSWORD! };
const demo = (role: string) => ({ email: `${role}@tugmademo.ph`, password: process.env.DEMO_USER_PASSWORD! });
const HERO_EXC = 'EXC-CTRL-005-TX-847291';

let app: NestExpressApplication;
let soroban: FakeSoroban;
const agents: Record<string, request.Agent> = {};

async function login(name: string, creds: { email: string; password: string }) {
  const agent = request.agent(app.getHttpServer());
  const res = await agent.post('/api/auth/login').send(creds);
  expect(res.status).toBe(200);
  agents[name] = agent;
  return res;
}

beforeAll(async () => {
  soroban = new FakeSoroban();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(SorobanService)
    .useValue(soroban)
    .compile();
  app = configureApp(moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false }));
  await app.init();
  await app.get(SeedService).run();
  for (const role of ['compliance', 'risk', 'ops', 'auditor', 'viewer']) await login(role, demo(role));
  await login('admin', ADMIN);
});

afterAll(async () => {
  await app?.close();
});

describe('auth', () => {
  it('logs in without leaking the password hash and sets both cookies', async () => {
    const res = await request(app.getHttpServer()).post('/api/auth/login').send(ADMIN);
    expect(res.body).toMatchObject({ email: ADMIN.email, role: 'ADMIN' });
    expect(res.body.password_hash).toBeUndefined();
    const cookies = res.headers['set-cookie'] as unknown as string[];
    expect(cookies.some((c) => c.startsWith('access_token='))).toBe(true);
    expect(cookies.some((c) => c.startsWith('refresh_token='))).toBe(true);
  });

  it('rejects bad credentials and unauthenticated requests with { detail }', async () => {
    const bad = await request(app.getHttpServer()).post('/api/auth/login').send({ ...ADMIN, password: 'wrong' });
    expect(bad.status).toBe(401);
    expect(bad.body.detail).toBe('Invalid email or password.');
    expect((await request(app.getHttpServer()).get('/api/auth/me')).status).toBe(401);
    expect((await request(app.getHttpServer()).get('/api/dashboard/summary')).status).toBe(401);
  });

  it('answers forgot-password generically for unknown emails', async () => {
    const res = await request(app.getHttpServer()).post('/api/auth/forgot-password').send({ email: 'unknown@example.com' });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/If that email is registered/);
  });

  it('logs out', async () => {
    const agent = request.agent(app.getHttpServer());
    await agent.post('/api/auth/login').send(demo('viewer'));
    expect((await agent.post('/api/auth/logout')).status).toBe(200);
    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });
});

describe('control engine results', () => {
  it('reports the dashboard KPIs derived from the 10k dataset', async () => {
    const { body } = await agents.admin.get('/api/dashboard/summary');
    expect(body.kpis).toMatchObject({ transactions_analyzed: 10000, controls_tested: 5, exceptions: 132, high_risk: 78 });
    const by = Object.fromEntries(body.control_health.map((c: { control_code: string }) => [c.control_code, c]));
    expect(by['CTRL-005']).toMatchObject({ records_tested: 10000, failed_count: 82, not_testable_count: 150 });
    expect(by['CTRL-002']).toMatchObject({ failed_count: 30 });
    expect(by['CTRL-004']).toMatchObject({ warning_count: 10 });
    expect(by['CTRL-003']).toMatchObject({ records_tested: 10000, warning_count: 4, failed_count: 6, passed_count: 9990, not_testable_count: 0 });
  });

  it('flags AMLC covered transactions and structuring', async () => {
    const covered = await agents.admin.get('/api/transactions?control=CTRL-003&test_status=WARNING&page_size=100');
    expect(covered.body.total).toBe(4);
    for (const t of covered.body.transactions) expect(t.transaction_amount).toBeGreaterThan(500000);

    const split = await agents.admin.get('/api/transactions?control=CTRL-003&test_status=FAIL&page_size=100');
    expect(split.body.total).toBe(6);
    const tx = split.body.transactions[0];
    const { body } = await agents.admin.get(`/api/exceptions/EXC-CTRL-003-${tx.transaction_id}`);
    expect(body.exception).toMatchObject({ defect_type: 'possible_structuring', severity: 'HIGH' });
    expect(body.exception.explanation.actual).toMatch(new RegExp(`^3 transactions for ${tx.merchant_id} on \\d{4}-\\d{2}-\\d{2} totalling PHP 1,4\\d\\d,\\d{3}\\.\\d{2}`));
    const detail = await agents.admin.get(`/api/transactions/${tx.transaction_id}`);
    expect(detail.body.control_results).toContainEqual({ control_code: 'CTRL-003', result: 'FAIL' });
    const one = await agents.admin.get(`/api/transactions/${covered.body.transactions[0].transaction_id}`);
    expect(one.body.control_results).toContainEqual({ control_code: 'CTRL-003', result: 'WARNING' });
    expect(one.body.transaction.test_status).toBe('WARNING');
  });

  it('explains the hero exception', async () => {
    const { body } = await agents.admin.get(`/api/exceptions/${HERO_EXC}`);
    expect(body.exception.transaction_id).toBe('TX-847291');
    expect(body.exception.explanation).toMatchObject({
      expected: 'PHP 10,000.00', actual: 'PHP 9,500.00', variance: 'PHP 500.00', result: 'FAILED',
    });
  });

  it('returns money as numbers', async () => {
    const { body } = await agents.admin.get('/api/transactions/TX-847291');
    expect(body.transaction).toMatchObject({ transaction_amount: 10000, actual_settlement: 9500, test_status: 'FAIL' });
    expect(body.control_results).toContainEqual({ control_code: 'CTRL-005', result: 'FAIL' });
  });

  it('paginates, filters, searches and sorts transactions', async () => {
    const all = await agents.admin.get('/api/transactions');
    expect(all.body).toMatchObject({ total: 10000, pages: 400 });
    expect(all.body.transactions).toHaveLength(25);
    expect((await agents.admin.get('/api/transactions?page_size=500')).status).toBe(422);
    expect((await agents.admin.get('/api/transactions?search=847291')).body.total).toBe(1);
    const failed = await agents.admin.get('/api/transactions?control=CTRL-005&test_status=FAIL&page_size=100');
    expect(failed.body.total).toBe(82);
    const sorted = await agents.admin.get('/api/transactions?sort=transaction_amount&direction=desc');
    const amounts = sorted.body.transactions.map((t: { transaction_amount: number }) => t.transaction_amount);
    expect(amounts).toEqual([...amounts].sort((a, b) => b - a));
  });

  it('appends a run on re-run without duplicating exceptions', async () => {
    const before = (await agents.admin.get('/api/controls/CTRL-005')).body;
    const run = await agents.ops.post('/api/controls/run');
    expect(run.status).toBe(200);
    const after = (await agents.admin.get('/api/controls/CTRL-005')).body;
    expect(after.runs).toHaveLength(before.runs.length + 1);
    expect(after.exceptions_count).toBe(before.exceptions_count);
    expect((await agents.viewer.post('/api/controls/run')).status).toBe(403);
  });

  it('builds the evidence chain', async () => {
    const { body } = await agents.admin.get(`/api/exceptions/${HERO_EXC}/chain`);
    expect(body.chain.map((s: { step: string }) => s.step)).toEqual([
      'REGULATION', 'REQUIREMENT', 'CONTROL', 'TEST', 'TRANSACTION', 'EXCEPTION', 'REMEDIATION', 'EVIDENCE',
    ]);
  });

  it('lists the organization and regulatory sources', async () => {
    const org = await agents.admin.get('/api/organization');
    expect(org.body.users).toHaveLength(7);
    expect(org.body.users.every((u: object) => !('password_hash' in u))).toBe(true);
    expect((await agents.admin.get('/api/regulatory/sources')).body.sources).toHaveLength(2);
  });
});

describe('exception workflow', () => {
  it('walks the hero exception OPEN -> VERIFIED with evidence and segregation of duties', async () => {
    const move = (who: string, to: string) => agents[who].post(`/api/exceptions/${HERO_EXC}/transition`).send({ to_status: to });
    expect((await move('ops', 'RESOLVED')).status).toBe(400); // illegal jump
    expect((await move('ops', 'IN_REVIEW')).status).toBe(200);
    expect((await move('ops', 'REMEDIATION')).status).toBe(200);
    expect((await move('ops', 'RESOLVED')).body.detail).toMatch(/evidence/);

    const exc = (await agents.ops.get(`/api/exceptions/${HERO_EXC}`)).body.exception;
    const ev = await agents.ops.post('/api/evidence').send({
      name: 'Bank statement', evidence_type: 'DOCUMENT', content: 'Shortfall of PHP 500 refunded',
      exception_id: exc.id, control_id: exc.control_id, transaction_id: exc.transaction_id,
    });
    expect(ev.status).toBe(200);
    expect(ev.body.evidence.content_hash).toMatch(/^[0-9a-f]{64}$/);
    expect((await move('ops', 'RESOLVED')).body.detail).toMatch(/remediation/);
    await agents.ops.post(`/api/exceptions/${HERO_EXC}/remediation`).send({ status: 'COMPLETED', completion_note: 'Refunded' });
    expect((await move('ops', 'RESOLVED')).status).toBe(200);

    expect((await move('ops', 'VERIFIED')).status).toBe(403); // PAYMENT_OPS can't verify
    expect((await move('compliance', 'VERIFIED')).status).toBe(200);
    const audit = await agents.compliance.get(`/api/audit-logs?entity_id=${exc.id}`);
    expect(audit.body.audit_logs.map((l: { action: string }) => l.action)).toEqual(
      expect.arrayContaining(['exception:transition', 'exception:remediation']),
    );
    const evAudit = await agents.compliance.get(`/api/audit-logs?entity_id=${ev.body.evidence.id}`);
    expect(evAudit.body.audit_logs[0]).toMatchObject({ action: 'evidence:upload', user_role: 'PAYMENT_OPS' });
  });

  it('denies every write to read-only roles with 403 (never 400)', async () => {
    const code = HERO_EXC;
    for (const who of ['auditor', 'viewer']) {
      expect((await agents[who].post(`/api/exceptions/${code}/transition`).send({ to_status: 'IN_REVIEW' })).status).toBe(403);
      expect((await agents[who].post(`/api/exceptions/${code}/transition`).send({ to_status: 'BOGUS' })).status).toBe(403);
      expect((await agents[who].post(`/api/exceptions/${code}/assign`).send({ owner_id: 'x' })).status).toBe(403);
      expect((await agents[who].post(`/api/exceptions/${code}/comment`).send({ text: 'x' })).status).toBe(403);
      expect((await agents[who].post('/api/evidence').send({ name: 'x', evidence_type: 'x' })).status).toBe(403);
      expect((await agents[who].post('/api/evidence-packages/generate').send({ period_start: '2026-01-01', period_end: '2026-03-31' })).status).toBe(403);
    }
    expect((await agents.viewer.get('/api/audit-logs')).status).toBe(403);
    expect((await agents.auditor.get('/api/audit-logs')).status).toBe(200);
  });

  it('exposes no route that edits or deletes audit logs', async () => {
    for (const method of ['put', 'patch', 'delete'] as const) {
      expect([404, 405]).toContain((await agents.admin[method]('/api/audit-logs')).status);
    }
  });
});

describe('evidence packages', () => {
  it('reproduces the same SHA-256 for the same period', async () => {
    const period = { period_start: '2026-01-01', period_end: '2026-03-31' };
    const a = await agents.compliance.post('/api/evidence-packages/generate').send(period);
    const b = await agents.compliance.post('/api/evidence-packages/generate').send(period);
    expect(a.body.package.canonical_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(b.body.package.canonical_hash).toBe(a.body.package.canonical_hash);
    expect(a.body.package.stellar).toMatchObject({ verification_status: 'NOT_SUBMITTED', transaction_hash: null, network: 'TESTNET' });
  });

  it('exports a finalized package in canonical form that re-hashes to its own hash', async () => {
    const gen = await agents.compliance.post('/api/evidence-packages/generate').send({ period_start: '2026-01-01', period_end: '2026-01-31' });
    const pkg = gen.body.package;

    // Read-only roles can export too: an auditor is who most needs a copy.
    const res = await agents.auditor.get(`/api/evidence-packages/${pkg.id}/export`);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toBe(`attachment; filename="tugma-${pkg.id}.json"`);
    expect(res.headers['cache-control']).toBe('no-store');

    const out = res.body;
    expect(out).toMatchObject({
      format: 'tugma.evidence-package', format_version: 1, package_id: pkg.id, canonical_hash: pkg.canonical_hash,
      period_start: '2026-01-01', period_end: '2026-01-31', hash_algorithm: 'sha256',
      network: { name: 'TESTNET', contract_id: soroban.contractId },
    });
    expect(out.org).toMatch(/^org_[0-9a-f]{32}$/);
    expect(JSON.stringify(out)).not.toContain(DEMO_ORG_ID);
    expect(createHash('sha256').update(out.canonical_manifest).digest('hex')).toBe(pkg.canonical_hash);
    expect(JSON.parse(out.canonical_manifest)).toEqual(out.manifest);

    const audit = await app.get(PrismaService).auditLog.findFirst({ where: { action: 'package:export', entity_id: pkg.id } });
    expect(audit).not.toBeNull();
  });

  it('refuses to export a package that does not exist, or without a session', async () => {
    expect((await agents.auditor.get('/api/evidence-packages/pkg-1999-01-01-1999-01-31/export')).status).toBe(404);
    expect((await request(app.getHttpServer()).get('/api/evidence-packages/pkg-2026-01-01-2026-01-31/export')).status).toBe(401);
  });

  it('exports one evidence record that checks against its line in a package manifest', async () => {
    const created = await agents.ops.post('/api/evidence').send({
      name: 'Per-document proof sample', evidence_type: 'DOCUMENT', content: 'Bank statement line 42', source_system: 'core-banking',
    });
    expect(created.status).toBe(200);
    const ev = created.body.evidence;

    const res = await agents.auditor.get(`/api/evidence/${ev.id}/export`);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toBe(`attachment; filename="tugma-evidence-${ev.id}.json"`);
    const item = res.body;
    expect(item).toMatchObject({ format: 'tugma.evidence-item', evidence_id: ev.id, content_hash: ev.content_hash });
    expect(item.hash_input).toEqual({ name: 'Per-document proof sample', type: 'DOCUMENT', content: 'Bank statement line 42', source: 'core-banking' });
    expect(createHash('sha256').update(item.canonical_hash_input).digest('hex')).toBe(ev.content_hash);

    // A package for the day the evidence was recorded lists exactly that line.
    const day = new Date(ev.created_at).toISOString().slice(0, 10);
    const gen = await agents.compliance.post('/api/evidence-packages/generate').send({ period_start: day, period_end: day });
    const pkgExport = (await agents.auditor.get(`/api/evidence-packages/${gen.body.package.id}/export`)).body;
    expect(pkgExport.manifest.evidence).toContain(item.manifest_entry);

    expect((await agents.auditor.get('/api/evidence/evd-does-not-exist/export')).status).toBe(404);
  });
});

describe('Stellar attestation (Freighter flow against the contract stand-in)', () => {
  const alice = Keypair.random(); // compliance officer's wallet
  const bob = Keypair.random(); // risk officer's wallet
  let pkg: { id: string; canonical_hash: string };
  let chainOrg: string; // the opaque id the contract knows the demo organization by

  async function linkWallet(who: string, kp: Keypair) {
    const ch = await agents[who].post('/api/stellar/wallet/challenge').send({ address: kp.publicKey() });
    const signature = Buffer.from(kp.signMessage(ch.body.message)).toString('base64');
    return agents[who].post('/api/stellar/wallet/link').send({ challenge: ch.body.challenge, signature });
  }

  async function signAndSubmit(who: string, prep: { xdr: string; network_passphrase: string; pending_id: string }, kp: Keypair) {
    const tx = TransactionBuilder.fromXDR(prep.xdr, prep.network_passphrase);
    tx.sign(kp);
    return agents[who].post('/api/stellar/submit').send({ pending_id: prep.pending_id, signed_xdr: tx.toXDR() });
  }

  beforeAll(async () => {
    const gen = await agents.compliance.post('/api/evidence-packages/generate').send({ period_start: '2026-02-01', period_end: '2026-02-28' });
    pkg = gen.body.package;
  });

  it('links wallets only with a valid signature from that account', async () => {
    const ch = await agents.compliance.post('/api/stellar/wallet/challenge').send({ address: alice.publicKey() });
    const forged = Buffer.from(bob.signMessage(ch.body.message)).toString('base64');
    expect((await agents.compliance.post('/api/stellar/wallet/link').send({ challenge: ch.body.challenge, signature: forged })).status).toBe(400);

    const linked = await linkWallet('compliance', alice);
    expect(linked.body).toMatchObject({ address: alice.publicKey(), is_signer: false });
    expect((await linkWallet('risk', alice)).status).toBe(409);
    expect((await linkWallet('risk', bob)).status).toBe(200);
  });

  it('shows admins which linked wallets still need add_signer', async () => {
    expect((await agents.compliance.get('/api/stellar/signers')).status).toBe(403);
    const { body } = await agents.admin.get('/api/stellar/signers');
    chainOrg = body.onchain_org_id;
    expect(chainOrg).toMatch(/^org_[0-9a-f]{32}$/);
    expect(chainOrg).not.toContain(DEMO_ORG_ID);
    expect(body.pending_count).toBe(2);
    expect(body.script_command).toBe(
      `CONTRACT_ID=${body.contract_id} ORG=${chainOrg} NETWORK=testnet ./contracts/scripts/authorize-signers.sh ` +
        body.wallets.map((w: { address: string }) => w.address).join(' '),
    );
    const maria = body.wallets.find((w: { role: string }) => w.role === 'COMPLIANCE');
    expect(maria).toMatchObject({ address: alice.publicKey(), is_signer: false });
    expect(maria.command).toContain(`add_signer --org ${chainOrg} --signer ${alice.publicKey()}`);
    expect(maria.command).not.toContain(DEMO_ORG_ID);
  });

  it('refuses to prepare an attestation for a wallet the contract has not authorized', async () => {
    const res = await agents.compliance.post(`/api/stellar/packages/${pkg.id}/attest/prepare`);
    expect(res.status).toBe(400);
    expect(res.body.detail).toMatch(/not an authorized signer/);
    // A signer authorized under the readable id is not a signer: the contract only knows the opaque id.
    soroban.signers.add(`${DEMO_ORG_ID}|${alice.publicKey()}`);
    expect((await agents.compliance.get('/api/stellar/wallet')).body.is_signer).toBe(false);
    soroban.signers.add(`${chainOrg}|${alice.publicKey()}`);
    soroban.signers.add(`${chainOrg}|${bob.publicKey()}`);
    expect((await agents.compliance.get('/api/stellar/wallet')).body.is_signer).toBe(true);
    const after = (await agents.admin.get('/api/stellar/signers')).body;
    expect(after).toMatchObject({ pending_count: 0, script_command: null });
  });

  it('sends the contract the opaque organization id, never the readable one', async () => {
    const prep = (await agents.compliance.post(`/api/stellar/packages/${pkg.id}/attest/prepare`)).body;
    // attest(attester, org, package_id, period_start, period_end, hash): the arguments as the contract receives them.
    const args = soroban.preparedArgs(prep.xdr, prep.network_passphrase);
    expect(args[1]).toBe(chainOrg);
    expect(JSON.stringify(args.slice(1, 5))).not.toContain(DEMO_ORG_ID);
    expect(Buffer.from(prep.xdr, 'base64').toString('latin1')).not.toContain(DEMO_ORG_ID);
  });

  it('attests, rejects swapped envelopes, and blocks double submits', async () => {
    const prep = (await agents.compliance.post(`/api/stellar/packages/${pkg.id}/attest/prepare`)).body;
    const other = (await agents.compliance.post(`/api/stellar/packages/${pkg.id}/attest/prepare`)).body;
    expect((await signAndSubmit('compliance', { ...other, pending_id: prep.pending_id }, alice)).status).toBe(400);
    expect((await agents.risk.post('/api/stellar/submit').send({ pending_id: prep.pending_id, signed_xdr: prep.xdr })).status).toBe(404);

    const res = await signAndSubmit('compliance', prep, alice);
    expect(res.status).toBe(200);
    expect(res.body.attestation).toMatchObject({ version: 1, verification_status: 'ATTESTED', attester_address: alice.publicKey() });
    expect((await signAndSubmit('compliance', prep, alice)).status).toBe(409);
    expect((await agents.compliance.post(`/api/stellar/packages/${pkg.id}/attest/prepare`)).status).toBe(409);
  });

  it('enforces roles and segregation of duties on countersign', async () => {
    expect((await agents.auditor.post(`/api/stellar/packages/${pkg.id}/attest/prepare`)).status).toBe(403);
    expect((await agents.ops.post(`/api/stellar/packages/${pkg.id}/countersign/prepare`)).status).toBe(403);
    expect((await agents.compliance.post(`/api/stellar/packages/${pkg.id}/countersign/prepare`)).status).toBe(403);

    const prep = (await agents.risk.post(`/api/stellar/packages/${pkg.id}/countersign/prepare`)).body;
    const res = await signAndSubmit('risk', prep, bob);
    expect(res.status).toBe(200);
    expect(res.body.attestation).toMatchObject({ verification_status: 'VERIFIED', verifier_address: bob.publicKey() });
  });

  it('verifies publicly and reflects status on the package list', async () => {
    const v = await request(app.getHttpServer()).get(`/api/stellar/verify/${pkg.canonical_hash}`);
    expect(v.body).toMatchObject({ found: true, package: { id: pkg.id } });
    expect(v.body.onchain).toMatchObject({ org: chainOrg, attester: alice.publicKey(), verifier: bob.publicKey(), version: 1 });
    expect(JSON.stringify(v.body.onchain)).not.toContain(DEMO_ORG_ID);
    expect((await request(app.getHttpServer()).get(`/api/stellar/verify/${'0'.repeat(64)}`)).body.found).toBe(false);
    expect((await request(app.getHttpServer()).get('/api/stellar/verify/not-a-hash')).status).toBe(400);

    const list = await agents.auditor.get('/api/evidence-packages');
    const p = list.body.packages.find((x: { id: string }) => x.id === pkg.id);
    expect(p.stellar).toMatchObject({ verification_status: 'VERIFIED', hash_matches_package: true });
  });

  it('rebuilds local records from chain state', async () => {
    const res = await agents.compliance.post(`/api/stellar/packages/${pkg.id}/sync`);
    expect(res.body.attestations).toHaveLength(1);
    expect(res.body.attestations[0]).toMatchObject({ verification_status: 'VERIFIED', attester_name: 'Maria Reyes' });
  });

  it('keeps the transaction hash on re-sync, and recovers it from the RPC when the local record is gone', async () => {
    const prisma = app.get(PrismaService);
    const before = await prisma.stellarAttestation.findFirstOrThrow({ where: { evidence_package_id: pkg.id, version: 1 } });
    expect(before.transaction_hash).toMatch(/^[0-9a-f]{64}$/);

    // A sync never blanks a hash it already has.
    const kept = await agents.compliance.post(`/api/stellar/packages/${pkg.id}/sync`);
    expect(kept.body.attestations[0].transaction_hash).toBe(before.transaction_hash);

    // Lose the local row (as after a CLI attestation or a missed confirmation): sync recovers the hash.
    await prisma.stellarAttestation.deleteMany({ where: { evidence_package_id: pkg.id } });
    const recovered = await agents.compliance.post(`/api/stellar/packages/${pkg.id}/sync`);
    expect(recovered.body.attestations[0]).toMatchObject({ version: 1, transaction_hash: before.transaction_hash, ledger: before.ledger });
    expect(recovered.body.message).toBe('Synced 1 on-chain version(s).');

    // Past the RPC's event retention the hash can't be read back; sync says so instead of hiding it.
    await prisma.stellarAttestation.deleteMany({ where: { evidence_package_id: pkg.id } });
    soroban.eventsExpired = true;
    try {
      const expired = await agents.compliance.post(`/api/stellar/packages/${pkg.id}/sync`);
      expect(expired.body.attestations[0].transaction_hash).toBeNull();
      expect(expired.body.message).toMatch(/version\(s\) 1 could not be recovered/);
    } finally {
      soroban.eventsExpired = false;
    }
    await agents.compliance.post(`/api/stellar/packages/${pkg.id}/sync`);
    const restored = await prisma.stellarAttestation.findFirstOrThrow({ where: { evidence_package_id: pkg.id, version: 1 } });
    expect(restored.transaction_hash).toBe(before.transaction_hash);
  });
});


describe('reference provenance', () => {
  // Runs after the Stellar attestation suite: the package's version 1 is on-chain.
  const listed = async (id: string) =>
    (await agents.auditor.get('/api/evidence-packages')).body.packages.find((x: { id: string }) => x.id === id);

  it('marks confirmed, unconfirmed and missing references, and corroborates on sync', async () => {
    const prisma = app.get(PrismaService);
    const pkg = await prisma.evidencePackage.findFirstOrThrow({
      where: { organization_id: DEMO_ORG_ID, period_start: '2026-02-01', period_end: '2026-02-28' },
    });
    const pkgId = pkg.id;
    const row = await prisma.stellarAttestation.findFirstOrThrow({ where: { evidence_package_id: pkgId, version: 1 } });
    const where = { id: row.id };
    const hash = row.transaction_hash!;
    expect(hash).toMatch(/^[0-9a-f]{64}$/);

    // A hash with no recorded source (as before provenance was tracked) is unconfirmed.
    await prisma.stellarAttestation.update({ where, data: { reference_source: null, reference_confirmed_at: null } });
    let p = await listed(pkgId);
    expect(p.attestations[0].provenance).toMatchObject({ status: 'UNCONFIRMED', source: null });
    expect(p.provenance_summary).toEqual({ CONFIRMED: 0, UNCONFIRMED: 1, GAP: 0 });

    // Sync matches it to the Attested event: confirmed from the RPC, same hash.
    const synced = await agents.compliance.post(`/api/stellar/packages/${pkgId}/sync`);
    expect(synced.body.attestations[0]).toMatchObject({ transaction_hash: hash, provenance: { status: 'CONFIRMED', source: 'RPC_EVENT' } });
    expect((await listed(pkgId)).stellar.provenance.status).toBe('CONFIRMED');

    // A recorded hash the event contradicts is a conflict: kept, reported, not confirmed.
    const wrong = 'e'.repeat(64);
    await prisma.stellarAttestation.update({ where, data: { transaction_hash: wrong, reference_source: null, reference_confirmed_at: null } });
    const conflict = await agents.compliance.post(`/api/stellar/packages/${pkgId}/sync`);
    expect(conflict.body.attestations[0].transaction_hash).toBe(wrong);
    expect(conflict.body.attestations[0].provenance.status).toBe('UNCONFIRMED');
    expect(conflict.body.attestations[0].provenance.note).toContain(hash);
    expect(conflict.body.message).toMatch(/version\(s\) 1 could not be confirmed/);

    // Past RPC retention: an unconfirmed hash stays unconfirmed, and a missing one is a gap.
    soroban.eventsExpired = true;
    try {
      await prisma.stellarAttestation.update({ where, data: { transaction_hash: hash } });
      const stale = await agents.compliance.post(`/api/stellar/packages/${pkgId}/sync`);
      expect(stale.body.attestations[0].provenance).toMatchObject({ status: 'UNCONFIRMED' });
      expect(stale.body.attestations[0].provenance.note).toMatch(/no longer holds events/);

      await prisma.stellarAttestation.deleteMany({ where: { evidence_package_id: pkgId } });
      const gap = await agents.compliance.post(`/api/stellar/packages/${pkgId}/sync`);
      expect(gap.body.attestations[0]).toMatchObject({ transaction_hash: null, provenance: { status: 'GAP' } });
      expect((await listed(pkgId)).provenance_summary).toEqual({ CONFIRMED: 0, UNCONFIRMED: 0, GAP: 1 });
    } finally {
      soroban.eventsExpired = false;
    }

    // Once events are readable again, the gap closes with a confirmed reference.
    const back = await agents.compliance.post(`/api/stellar/packages/${pkgId}/sync`);
    expect(back.body.attestations[0]).toMatchObject({ transaction_hash: hash, provenance: { status: 'CONFIRMED', source: 'RPC_EVENT' } });

    const timeline = await agents.auditor.get(`/api/evidence-packages/${pkgId}/timeline`);
    const attested = timeline.body.events.filter((e: { kind: string }) => e.kind === 'attested');
    expect(attested[0].provenance.status).toBe('CONFIRMED');
  });
});

describe('HTTP hardening', () => {
  const http = () => request(app.getHttpServer());

  it('sends security headers and hides the framework', async () => {
    const res = await http().get('/api/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toBeDefined();
    expect(res.headers['x-frame-options']).toBeDefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('blocks state-changing requests from other origins (CSRF)', async () => {
    const evil = await agents.ops.post(`/api/exceptions/${HERO_EXC}/comment`).set('Origin', 'https://evil.example').send({ text: 'x' });
    expect(evil.status).toBe(403);
    const own = await agents.ops.post(`/api/exceptions/${HERO_EXC}/comment`).set('Origin', 'http://localhost:3000').send({ text: 'ok' });
    expect(own.status).toBe(200);
  });

  it('ignores HTML form posts (JSON bodies only)', async () => {
    const res = await http().post('/api/auth/login').type('form').send(ADMIN);
    expect(res.status).toBe(422);
  });

  it('rejects oversized bodies', async () => {
    const res = await agents.ops.post(`/api/exceptions/${HERO_EXC}/comment`).send({ text: 'x'.repeat(200_000) });
    expect(res.status).toBe(413);
    expect(res.body).toEqual({ detail: 'Request body too large.' });
    const bad = await http().post('/api/auth/login').set('Content-Type', 'application/json').send('{"email":');
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ detail: 'Malformed JSON body.' });
  });

  it('issues SameSite=Lax httpOnly session cookies by default', async () => {
    const res = await http().post('/api/auth/login').send(ADMIN);
    const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('access_token='))!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
  });

  it('rate-limits credential endpoints', async () => {
    process.env.RATE_LIMIT = 'on';
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 12; i++) {
        statuses.push((await http().post('/api/auth/forgot-password').send({ email: `probe${i}@example.com` })).status);
      }
      expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true);
      expect(statuses.slice(10)).toEqual([429, 429]);
    } finally {
      process.env.RATE_LIMIT = 'off';
    }
  });
});

describe('key custody', () => {
  it('loads a Stellar secret key only in the opt-in two-party signer', () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.spec.ts') ? [] : [join(dir, e.name)]);
    const signer = join(__dirname, '../src/stellar/tugma-signer.ts');
    const settings = join(__dirname, '../src/config.ts'); // validates the setting, never uses it
    for (const file of walk(join(__dirname, '../src'))) {
      if (file === signer) continue;
      const src = readFileSync(file, 'utf8');
      expect(src).not.toMatch(/Keypair\.fromSecret|STELLAR_SECRET|\.sign\(\s*Keypair/);
      if (file !== settings) expect(src).not.toMatch(/tugmaSecret|MULTISIG_TUGMA_SIGNER_SECRET/);
    }
    // TUGMA's two-party key (off unless configured): loaded once, kept in a private field, never logged.
    const src = readFileSync(signer, 'utf8');
    expect(src.match(/Keypair\.fromSecret\(/g)).toHaveLength(1);
    expect(src).toMatch(/readonly #keypair/);
    expect(src).not.toMatch(/console\.|Logger|\.secret\(\)/);
  });
});

describe('two-party attestation (off by default)', () => {
  it('is not offered, and its routes answer 404, without the MULTISIG_* settings', async () => {
    const cfg = (await request(app.getHttpServer()).get('/api/stellar/config')).body;
    expect(cfg.multisig).toBeUndefined();
    const pkg = (await agents.compliance.get('/api/evidence-packages')).body.packages.find((p: { status: string }) => p.status === 'FINALIZED');
    expect(pkg).not.toHaveProperty('cosign');
    expect((await agents.compliance.post(`/api/stellar/packages/${pkg.id}/cosign/request`)).status).toBe(404);
    const id = '00000000-0000-4000-8000-000000000000';
    expect((await request(app.getHttpServer()).get(`/api/stellar/cosign/${id}`)).status).toBe(404);
    expect((await agents.compliance.post(`/api/stellar/cosign/${id}/submit`).send({ signed_xdr: 'AAAA' })).status).toBe(404);
  });
});

describe('follow-ups and reminders', () => {
  it('reports overdue exceptions by age and attestations awaiting countersignature', async () => {
    const prisma = app.get(PrismaService);
    const open = await prisma.controlException.findFirst({ where: { organization_id: DEMO_ORG_ID, status: 'OPEN' }, orderBy: { exception_code: 'asc' } });
    const ops = await prisma.user.findUnique({ where: { email: 'ops@tugmademo.ph' } });
    await prisma.controlException.update({
      where: { id: open!.id },
      data: { due_date: new Date(Date.now() - 40 * 86_400_000), owner_id: ops!.id, owner_name: ops!.name },
    });

    const { body } = await agents.viewer.get('/api/follow-ups');
    const openCount = await prisma.controlException.count({ where: { organization_id: DEMO_ORG_ID, status: { in: ['OPEN', 'IN_REVIEW', 'REMEDIATION'] } } });
    expect(Object.values(body.ageing as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(openCount);
    expect(body.ageing.overdue_30_plus).toBeGreaterThanOrEqual(1);
    expect(body.overdue[0]).toMatchObject({ exception_code: open!.exception_code, bucket: 'overdue_30_plus' });
    expect(body.overdue[0].days_overdue).toBeGreaterThanOrEqual(39);
    const pending = await prisma.stellarAttestation.count({ where: { organization_id: DEMO_ORG_ID, verifier_address: null, verification_status: { not: 'CO_SIGNED' } } });
    expect(body.awaiting_countersign).toHaveLength(pending);
    expect(body.email_configured).toBe(false);
  });

  it('lets only admins and compliance send reminders, and audits them', async () => {
    expect((await agents.viewer.post('/api/follow-ups/remind')).status).toBe(403);
    expect((await agents.ops.post('/api/follow-ups/remind')).status).toBe(403);
    const res = await agents.compliance.post('/api/follow-ups/remind');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ email_configured: false, sent: 0 });
    expect(res.body.recipients).toBeGreaterThanOrEqual(1);
    expect(res.body.not_sent).toBe(res.body.recipients);
    const log = await app.get(PrismaService).auditLog.findFirst({ where: { action: 'reminders:send' }, orderBy: { timestamp: 'desc' } });
    expect(log?.after_state).toMatchObject({ recipients: res.body.recipients });
  });
});

describe('daily schedule', () => {
  it('shows the schedule on the dashboard and records scheduled runs', async () => {
    const before = (await agents.viewer.get('/api/dashboard/summary')).body.schedule;
    expect(before).toMatchObject({ enabled: true, daily_at: '02:00', timezone: 'Asia/Manila', reminders: false });
    expect(new Date(before.next_run).getTime()).toBeGreaterThan(Date.now());

    const result = await app.get(SchedulerService).runOnce();
    expect(result).toMatchObject({ exceptions: 132, reminders: null });
    const after = (await agents.viewer.get('/api/dashboard/summary')).body;
    expect(after.schedule.last_run.triggered_by).toBe('scheduler');
    expect(after.kpis.exceptions).toBe(132);
  });
});

describe('package timeline', () => {
  it('lists a package history with Stellar links for on-chain events', async () => {
    const prisma = app.get(PrismaService);
    const attested = await prisma.stellarAttestation.findFirst({ where: { organization_id: DEMO_ORG_ID }, orderBy: { submitted_at: 'asc' } });
    const pkgId = attested?.evidence_package_id ?? (await prisma.evidencePackage.findFirst({ where: { organization_id: DEMO_ORG_ID } }))!.id;

    const { status, body } = await agents.auditor.get(`/api/evidence-packages/${pkgId}/timeline`);
    expect(status).toBe(200);
    const kinds = body.events.map((e: { kind: string }) => e.kind);
    expect(kinds[0]).toBe('generated');
    const times = body.events.map((e: { at: string }) => e.at);
    expect(times).toEqual([...times].sort());
    if (attested) {
      const ev = body.events.find((e: { kind: string; tx_hash: string }) => e.kind === 'attested' && e.tx_hash === attested.transaction_hash);
      expect(ev).toMatchObject({ ledger: attested.ledger });
      if (attested.transaction_hash) expect(ev.link).toMatch(new RegExp(`/tx/${attested.transaction_hash}$`));
    }
    expect((await agents.auditor.get('/api/evidence-packages/does-not-exist/timeline')).status).toBe(404);
  });
});

describe('audit report', () => {
  it('returns the report data for a finalized package and records that it was opened', async () => {
    const gen = await agents.compliance.post('/api/evidence-packages/generate').send({ period_start: '2026-02-01', period_end: '2026-02-28' });
    const pkg = gen.body.package;
    const { status, body } = await agents.auditor.get(`/api/evidence-packages/${pkg.id}/report`);
    expect(status).toBe(200);
    expect(body.package).toMatchObject({ id: pkg.id, canonical_hash: pkg.canonical_hash, status: 'FINALIZED' });
    expect(body.package.manifest).toBeUndefined();
    expect(body.network).toMatchObject({ name: 'TESTNET', contract_id: soroban.contractId });
    expect(body.organization.chain_org_id).toMatch(/^org_[0-9a-f]{32}$/);
    expect(body.exceptions).toHaveLength(pkg.exceptions_count);
    expect(body.evidence).toHaveLength(pkg.evidence_count);
    expect(body.controls.map((c: { control_code: string }) => c.control_code)).toContain('CTRL-005');
    const ctrl5 = body.controls.find((c: { control_code: string }) => c.control_code === 'CTRL-005');
    expect(ctrl5).toMatchObject({ requirement_code: 'BSP-PS-04', regulator: 'BSP' });
    expect(Object.values(body.exceptions_by_severity as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(pkg.exceptions_count);

    const timeline = await agents.auditor.get(`/api/evidence-packages/${pkg.id}/timeline`);
    expect(timeline.body.events.map((e: { title: string }) => e.title)).toContain('Audit report opened');
    expect((await agents.auditor.get('/api/evidence-packages/pkg-2026-q1/report')).status).toBe(422);
  });
});
