import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, StellarAttestation } from '@prisma/client';
import { createHash } from 'node:crypto';
import type { PublicUser } from '../auth/auth.guard';
import { AuditService } from '../common/audit.service';
import { config } from '../config';
import { PrismaService } from '../prisma.service';
import { ArchivedReference, checkReference, ExpectedVersion, REJECT } from './reference-check';
import { CONFIRMING_SOURCES, ReferenceSource, referenceProvenance } from './reference-provenance';
import { SorobanService } from './soroban.service';

export const REFERENCE_ARCHIVE_FORMAT = 'tugma.reference-archive';
export const EVENT_ARCHIVE_FORMAT = 'tugma.event-archive';
/** The most an import may hold: far more than an organization's attestations, far less than would strain the API. */
export const MAX_IMPORT_LINES = 5000;

/** What happened to one candidate reference. */
export type ImportOutcome =
  | 'RECOVERED' // filled a gap with a confirmed reference
  | 'CONFIRMED_EXISTING' // confirmed the hash already on record
  | 'ALREADY_CONFIRMED' // the same hash was confirmed before; kept as it was
  | 'CANDIDATE' // recorded as an unconfirmed candidate: nothing corroborated it
  | 'CONFLICT' // disagrees with the hash on record; the record is kept and the conflict reported
  | 'REJECTED' // failed a check
  | 'NO_LOCAL_VERSION' // no such on-chain version is recorded for this organization: sync the package first
  | 'OTHER_ORGANIZATION'; // another organization's attestation; ignored

export type ImportResult = {
  package_id: string | null;
  version: number | null;
  transaction_hash: string | null;
  event_id: string | null;
  outcome: ImportOutcome;
  source: ReferenceSource | null;
  code: string | null;
  detail: string;
  corroborated_by: string | null;
};

const isConfirmed = (row: StellarAttestation) =>
  !!row.transaction_hash && CONFIRMING_SOURCES.includes(row.reference_source as ReferenceSource) && !!row.reference_confirmed_at;

/**
 * Imports a versioned reference archive (or an event archive) and recovers the
 * transaction references it holds for this organization's on-chain versions.
 *
 * Each candidate is matched against what the contract stored for that version
 * (organization, package, version, canonical hash and ledger) and checked
 * against its transaction envelope and call result. It is then confirmed only
 * if the archive is a trusted capture (its SHA-256 is pinned in
 * STELLAR_TRUSTED_ARCHIVE_SHA256) or the RPC or Horizon returns the same
 * transaction and it passes the same checks. A confirmed reference already on
 * record is never replaced: a disagreement is reported as a conflict.
 */
@Injectable()
export class ReferenceImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly soroban: SorobanService,
    private readonly audit: AuditService,
  ) {}

  async importArchive(user: PublicUser, manifest: Record<string, unknown>, data: string) {
    const format = String(manifest.format ?? '');
    if (format !== REFERENCE_ARCHIVE_FORMAT && format !== EVENT_ARCHIVE_FORMAT) {
      throw new BadRequestException(`Not a reference archive or event archive (format "${format}").`);
    }
    if (manifest.format_version !== 1) throw new BadRequestException(`${format} version ${String(manifest.format_version)} is not supported; this API reads version 1.`);
    const sha256 = createHash('sha256').update(data, 'utf8').digest('hex');
    const candidates = this.parse(format, data);
    const cfg = config();
    const trusted = cfg.STELLAR_TRUSTED_ARCHIVE_SHA256.includes(sha256);
    const network = { networkPassphrase: cfg.STELLAR_NETWORK_PASSPHRASE, contractId: this.soroban.contractId };
    const org = await this.prisma.organization.findUnique({ where: { id: user.organization_id }, select: { chain_org_id: true } });
    if (!org) throw new NotFoundException('Organization not found.');

    const rows = await this.prisma.stellarAttestation.findMany({ where: { organization_id: user.organization_id } });
    const byVersion = new Map(rows.map((r) => [`${r.evidence_package_id}|${r.version}`, r]));
    const record = await this.prisma.stellarReferenceImport.create({
      data: {
        organization_id: user.organization_id, archive_format: format,
        archive_version: typeof manifest.archive_version === 'string' ? manifest.archive_version : null,
        archive_sha256: sha256, trusted, imported_by: user.id, imported_by_name: user.name, summary: {}, results: [],
      },
    });

    const results: ImportResult[] = [];
    for (const ref of candidates) {
      results.push(await this.importOne(ref, { trusted, network, chainOrg: org.chain_org_id, byVersion, importId: record.id, sha256 }));
    }
    const summary = Object.fromEntries(
      [...new Set(results.map((r) => r.outcome))].map((o) => [o, results.filter((r) => r.outcome === o).length]),
    );
    const visible = results.filter((r) => r.outcome !== 'OTHER_ORGANIZATION');
    const saved = await this.prisma.stellarReferenceImport.update({
      where: { id: record.id },
      data: { summary, results: visible as unknown as Prisma.InputJsonValue },
    });
    await this.audit.record(user, 'reference:import', 'reference_import', record.id, null, {
      archive_format: format, archive_version: saved.archive_version, archive_sha256: sha256, trusted, summary,
    });
    return { import: saved, message: this.message(saved.trusted, summary), results: visible };
  }

  /** One version's reference with its provenance and every import result about it. */
  async lookup(user: PublicUser, packageId: string, version: number) {
    const row = await this.prisma.stellarAttestation.findFirst({
      where: { organization_id: user.organization_id, evidence_package_id: packageId, version },
    });
    if (!row) throw new NotFoundException('No such attested version. Sync the package from chain first.');
    const imports = await this.prisma.stellarReferenceImport.findMany({
      where: { organization_id: user.organization_id }, orderBy: { created_at: 'desc' }, take: 200,
    });
    const history = imports.flatMap((imp) =>
      (imp.results as unknown as ImportResult[])
        .filter((r) => r.package_id === packageId && r.version === version)
        .map((r) => ({ ...r, import_id: imp.id, imported_at: imp.created_at, imported_by_name: imp.imported_by_name, archive_sha256: imp.archive_sha256, archive_version: imp.archive_version, archive_format: imp.archive_format, trusted: imp.trusted })),
    );
    return {
      evidence_package_id: packageId, version, network: row.network, contract_id: row.contract_id,
      canonical_hash: row.attestation_hash, ledger: row.ledger, transaction_hash: row.transaction_hash,
      provenance: referenceProvenance(row), history,
    };
  }

  async list(user: PublicUser) {
    const imports = await this.prisma.stellarReferenceImport.findMany({
      where: { organization_id: user.organization_id }, orderBy: { created_at: 'desc' }, take: 50,
    });
    return { imports, trusted_sha256: config().STELLAR_TRUSTED_ARCHIVE_SHA256 };
  }

  // ---------------------------------------------------------------- helpers

  private parse(format: string, data: string): ArchivedReference[] {
    if (!data.endsWith('\n')) throw new BadRequestException('The archive data must end with a newline (JSON Lines).');
    const lines = data.slice(0, -1).split('\n');
    if (lines.length > MAX_IMPORT_LINES) throw new BadRequestException(`An import holds at most ${MAX_IMPORT_LINES} lines.`);
    const parsed = lines.map((l, i) => {
      try {
        return JSON.parse(l) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
      } catch {
        throw new BadRequestException(`Line ${i + 1} of the archive is not JSON.`);
      }
    });
    if (format === REFERENCE_ARCHIVE_FORMAT) return parsed as unknown as ArchivedReference[];
    // An event archive's Attested events: references whose transaction is still to be fetched.
    return parsed
      .filter((r) => r.type === 'attested' && !r.decode_error && r.raw)
      .map((r) => ({
        network_passphrase: r.network_passphrase, contract_id: r.contract_id,
        org: r.topics?.org, package_id: r.topics?.package_id, version: r.data?.version, canonical_hash: r.data?.hash,
        ledger: r.ledger, transaction_hash: r.transaction?.hash, event_id: r.event_id,
        event: { topics_xdr: r.raw.topics_xdr, value_xdr: r.raw.value_xdr }, transaction: null,
      }));
  }

  private async importOne(
    ref: ArchivedReference,
    ctx: { trusted: boolean; network: { networkPassphrase: string; contractId: string }; chainOrg: string; byVersion: Map<string, StellarAttestation>; importId: string; sha256: string },
  ): Promise<ImportResult> {
    const base = {
      package_id: typeof ref?.package_id === 'string' ? ref.package_id : null, version: Number.isInteger(ref?.version) ? ref.version : null,
      transaction_hash: typeof ref?.transaction_hash === 'string' ? ref.transaction_hash : null, event_id: typeof ref?.event_id === 'string' ? ref.event_id : null,
      source: null, code: null, corroborated_by: null,
    };
    const reject = (code: string, detail: string): ImportResult => ({ ...base, outcome: 'REJECTED', code, detail });

    // Network and contract first: a reference for another deployment is refused whoever it names.
    const identity = checkReference(ref, ctx.network);
    if (identity.code === REJECT.WRONG_NETWORK || identity.code === REJECT.WRONG_CONTRACT || identity.code === REJECT.MALFORMED) return reject(identity.code, identity.detail);
    if (ref.org !== ctx.chainOrg) return { ...base, outcome: 'OTHER_ORGANIZATION', detail: 'Attested by another organization; ignored.' };

    const row = ctx.byVersion.get(`${ref.package_id}|${ref.version}`);
    if (!row) return { ...base, outcome: 'NO_LOCAL_VERSION', detail: `No on-chain version ${ref.version} of ${ref.package_id} is recorded here. Sync the package from chain, then import again.` };
    const expected: ExpectedVersion = { org: ctx.chainOrg, package_id: row.evidence_package_id, version: row.version, canonical_hash: row.attestation_hash, ledger: row.ledger };

    const own = checkReference(ref, ctx.network, expected);
    if (!own.ok && own.code !== REJECT.MISSING_TRANSACTION) return reject(own.code, own.detail);

    let confirmed = false;
    let source: ReferenceSource = ctx.trusted ? 'TRUSTED_CAPTURE' : 'IMPORT';
    let corroboratedBy: string | null = null;
    let note: string | null = null;
    if (own.ok && ctx.trusted) {
      confirmed = true;
    } else {
      const { transaction, tried } = await this.soroban.fetchTransaction(ref.transaction_hash);
      if (transaction) {
        const { endpoint, ...tx } = transaction;
        const net = checkReference({ ...ref, transaction: tx }, ctx.network, expected);
        if (!net.ok) return reject(net.code, `${endpoint} contradicts it: ${net.detail}`);
        confirmed = true;
        corroboratedBy = endpoint;
        if (!ctx.trusted) source = 'CORROBORATED_IMPORT';
      } else {
        const where = tried.map((t) => `${t.endpoint}: ${t.outcome}`).join('; ') || 'no endpoint configured';
        note = ctx.trusted
          ? `Trusted capture without its transaction, and no endpoint returned it to check (${where}).`
          : `Imported candidate from archive ${ctx.sha256.slice(0, 12)}…: not corroborated, no endpoint returned the transaction (${where}).`;
      }
    }

    const evidence = {
      reference_import_id: ctx.importId, reference_archive_sha256: ctx.sha256,
      reference_event_id: base.event_id, reference_corroborated_by: corroboratedBy,
    };
    const result = (outcome: ImportOutcome, detail: string): ImportResult => ({
      ...base, outcome, source: confirmed ? source : source === 'TRUSTED_CAPTURE' ? source : 'IMPORT', corroborated_by: corroboratedBy, detail,
    });
    const save = async (data: Prisma.StellarAttestationUpdateInput) => {
      const updated = await this.prisma.stellarAttestation.update({ where: { id: row.id }, data });
      ctx.byVersion.set(`${row.evidence_package_id}|${row.version}`, updated);
    };

    if (isConfirmed(row)) {
      if (row.transaction_hash === ref.transaction_hash) return result('ALREADY_CONFIRMED', `Already confirmed (${row.reference_source}); kept as it was.`);
      return result('CONFLICT', `The archive names transaction ${ref.transaction_hash}, but ${row.transaction_hash} is confirmed (${row.reference_source}). The confirmed reference is kept.`);
    }
    if (row.transaction_hash && row.transaction_hash !== ref.transaction_hash) {
      const conflict = `Conflict: archive ${ctx.sha256.slice(0, 12)}… ${confirmed ? 'confirms' : 'names'} transaction ${ref.transaction_hash}, not the recorded one.`;
      await save({ reference_note: conflict });
      return result('CONFLICT', `${conflict} The recorded hash is kept, unconfirmed.`);
    }
    if (confirmed) {
      const recovered = !row.transaction_hash;
      await save({ transaction_hash: ref.transaction_hash, reference_source: source, reference_confirmed_at: new Date(), reference_note: null, ...evidence });
      return result(recovered ? 'RECOVERED' : 'CONFIRMED_EXISTING', own.ok ? own.detail : `transaction ${ref.transaction_hash}, checked against ${corroboratedBy}`);
    }
    if (!row.transaction_hash) {
      await save({ transaction_hash: ref.transaction_hash, reference_source: source === 'TRUSTED_CAPTURE' ? source : 'IMPORT', reference_confirmed_at: null, reference_note: note, ...evidence });
    }
    return result('CANDIDATE', note ?? 'Not corroborated.');
  }

  private message(trusted: boolean, summary: Record<string, number>) {
    const n = (k: string) => summary[k] ?? 0;
    const parts = [
      `${trusted ? 'Trusted capture' : 'Untrusted archive'}:`,
      `${n('RECOVERED')} recovered, ${n('CONFIRMED_EXISTING')} confirmed, ${n('ALREADY_CONFIRMED')} already confirmed`,
      n('CANDIDATE') ? `, ${n('CANDIDATE')} left unconfirmed (not corroborated)` : '',
      n('CONFLICT') ? `, ${n('CONFLICT')} conflict(s)` : '',
      n('REJECTED') ? `, ${n('REJECTED')} rejected` : '',
      n('NO_LOCAL_VERSION') ? `, ${n('NO_LOCAL_VERSION')} for versions not synced here` : '',
      '.',
    ];
    return parts.join(' ').replace(/ ,/g, ',').replace(/ \./, '.');
  }
}
