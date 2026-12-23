import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { EvidenceController } from './api/evidence.controller';
import { ExceptionsController } from './api/exceptions.controller';
import { FollowUpsController } from './api/follow-ups.controller';
import { FollowUpsService } from './api/follow-ups.service';
import { OverviewController } from './api/overview.controller';
import { TransactionsController } from './api/transactions.controller';
import { AuthController } from './auth/auth.controller';
import { AuthGuard } from './auth/auth.guard';
import { MailService } from './auth/mail.service';
import { AuditService } from './common/audit.service';
import { DetailExceptionFilter, PlainJsonInterceptor } from './common/http';
import { EngineService } from './engine/engine.service';
import { SchedulerService } from './engine/scheduler.service';
import { HealthController } from './health.controller';
import { PrismaService } from './prisma.service';
import { SeedService } from './seed/seed.service';
import { AttestationService } from './stellar/attestation.service';
import { CosignService } from './stellar/cosign.service';
import { ReferenceImportService } from './stellar/reference-import.service';
import { SorobanService } from './stellar/soroban.service';
import { StellarController } from './stellar/stellar.controller';
import { TugmaSigner } from './stellar/tugma-signer';

@Module({
  imports: [
    // Per-IP request budget; routes that are expensive or guessable tighten it with @Throttle.
    // In-memory store: fine for a single instance, use a shared store if you scale out.
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: 60_000, limit: 300 }],
      skipIf: () => process.env.RATE_LIMIT === 'off',
    }),
  ],
  controllers: [
    HealthController,
    AuthController,
    OverviewController,
    TransactionsController,
    ExceptionsController,
    FollowUpsController,
    EvidenceController,
    StellarController,
  ],
  providers: [
    PrismaService,
    MailService,
    AuditService,
    EngineService,
    FollowUpsService,
    SchedulerService,
    SeedService,
    SorobanService,
    TugmaSigner,
    AttestationService,
    CosignService,
    ReferenceImportService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: DetailExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: PlainJsonInterceptor },
  ],
})
export class AppModule {}
