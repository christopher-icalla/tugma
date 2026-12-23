import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, Public, PublicUser, RequirePerm } from '../auth/auth.guard';
import { parse } from '../common/util';
import { PrismaService } from '../prisma.service';
import { AttestationService } from './attestation.service';
import { CosignService } from './cosign.service';
import { ReferenceImportService } from './reference-import.service';
import { PublicLookupRateLimit, StellarWriteRateLimit } from '../common/rate-limits';

const ChallengeInput = z.object({ address: z.string().trim() });
const LinkInput = z.object({ challenge: z.string(), signature: z.string().min(1) });
const SubmitInput = z.object({ pending_id: z.string().uuid(), signed_xdr: z.string().min(1) });
const CosignId = z.string().uuid();
const CosignSubmitInput = z.object({ signed_xdr: z.string().min(1).max(20_000) });
// The archive's manifest.json and its data file (references.jsonl or events.jsonl) as text,
// so the checksum is taken over exactly the bytes the operator pinned.
const ImportInput = z.object({ manifest: z.record(z.unknown()), data: z.string().min(1).max(4_000_000) });
const Version = z.coerce.number().int().min(1);

@Controller('api/stellar')
export class StellarController {
  constructor(
    private readonly attestations: AttestationService,
    private readonly cosign: CosignService,
    private readonly prisma: PrismaService,
    private readonly references: ReferenceImportService,
  ) {}

  @Public()
  @Get('config')
  config() {
    return this.attestations.publicConfig();
  }

  /** Public: anyone holding a package hash can check it against the contract. */
  @Public()
  @PublicLookupRateLimit()
  @Get('verify/:hash')
  verify(@Param('hash') hash: string) {
    return this.attestations.verifyHash(hash);
  }

  @Get('attestations')
  async list(@CurrentUser() user: PublicUser) {
    const attestations = await this.prisma.stellarAttestation.findMany({
      where: { organization_id: user.organization_id },
      orderBy: [{ submitted_at: 'desc' }, { version: 'desc' }],
    });
    return { attestations };
  }

  // ------------------------------------------------------------- wallet

  @Get('wallet')
  wallet(@CurrentUser() user: PublicUser) {
    return this.attestations.walletStatus(user);
  }

  @StellarWriteRateLimit()
  @Post('wallet/challenge')
  @HttpCode(200)
  challenge(@CurrentUser() user: PublicUser, @Body() body: unknown) {
    return this.attestations.challenge(user, parse(ChallengeInput, body).address);
  }

  @StellarWriteRateLimit()
  @Post('wallet/link')
  @HttpCode(200)
  link(@CurrentUser() user: PublicUser, @Body() body: unknown) {
    const input = parse(LinkInput, body);
    return this.attestations.link(user, input.challenge, input.signature);
  }

  @Delete('wallet')
  unlink(@CurrentUser() user: PublicUser) {
    return this.attestations.unlink(user);
  }

  @Get('signers')
  @RequirePerm('signers:manage')
  signers(@CurrentUser() user: PublicUser) {
    return this.attestations.signerOverview(user);
  }

  // ------------------------------------------------------- attestations

  @StellarWriteRateLimit()
  @Post('packages/:id/attest/prepare')
  @HttpCode(200)
  @RequirePerm('package:attest')
  prepareAttest(@CurrentUser() user: PublicUser, @Param('id') id: string) {
    return this.attestations.prepareAttest(user, id);
  }

  @StellarWriteRateLimit()
  @Post('packages/:id/countersign/prepare')
  @HttpCode(200)
  @RequirePerm('package:countersign')
  prepareCountersign(@CurrentUser() user: PublicUser, @Param('id') id: string) {
    return this.attestations.prepareCountersign(user, id);
  }

  @StellarWriteRateLimit()
  @Post('packages/:id/sync')
  @HttpCode(200)
  @RequirePerm('package:attest')
  sync(@CurrentUser() user: PublicUser, @Param('id') id: string) {
    return this.attestations.sync(user, id);
  }

  // ------------------------------------------------- archive imports (D2)

  @StellarWriteRateLimit()
  @Post('reference-imports')
  @HttpCode(200)
  @RequirePerm('package:attest')
  importReferences(@CurrentUser() user: PublicUser, @Body() body: unknown) {
    const input = parse(ImportInput, body);
    return this.references.importArchive(user, input.manifest, input.data);
  }

  @Get('reference-imports')
  listImports(@CurrentUser() user: PublicUser) {
    return this.references.list(user);
  }

  /** One attested version's reference, its source, and what each import said about it. */
  @Get('packages/:id/references/:version')
  lookupReference(@CurrentUser() user: PublicUser, @Param('id') id: string, @Param('version') version: string) {
    return this.references.lookup(user, id, parse(Version, version));
  }

  // ---------------------------------------- two-party (multisig) attestation
  // Every route answers 404 unless MULTISIG_* is configured.

  @StellarWriteRateLimit()
  @Post('packages/:id/cosign/request')
  @HttpCode(200)
  @RequirePerm('package:attest')
  requestCosign(@CurrentUser() user: PublicUser, @Param('id') id: string) {
    return this.cosign.request(user, id);
  }

  @StellarWriteRateLimit()
  @Post('cosign/:id/rebuild')
  @HttpCode(200)
  @RequirePerm('package:attest')
  rebuildCosign(@CurrentUser() user: PublicUser, @Param('id') id: string) {
    return this.cosign.rebuild(user, parse(CosignId, id));
  }

  /** Public: the reviewer may have no TUGMA login. The id is unguessable, and the reviewer's signature is the authorization. */
  @Public()
  @PublicLookupRateLimit()
  @Get('cosign/:id')
  getCosign(@Param('id') id: string) {
    return this.cosign.get(parse(CosignId, id));
  }

  @Public()
  @StellarWriteRateLimit()
  @Post('cosign/:id/submit')
  @HttpCode(200)
  submitCosign(@Param('id') id: string, @Body() body: unknown) {
    return this.cosign.submitReviewer(parse(CosignId, id), parse(CosignSubmitInput, body).signed_xdr);
  }

  /** Role is re-checked through the pending transaction, which only its preparer can submit. */
  @StellarWriteRateLimit()
  @Post('submit')
  @HttpCode(200)
  submit(@CurrentUser() user: PublicUser, @Body() body: unknown) {
    const input = parse(SubmitInput, body);
    return this.attestations.submit(user, input.pending_id, input.signed_xdr);
  }
}
