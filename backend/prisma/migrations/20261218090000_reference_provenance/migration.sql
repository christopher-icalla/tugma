-- Reference provenance: where each attestation's transaction hash came from and
-- whether it was confirmed against the network. Additive; existing rows keep
-- their data.
-- AlterTable
ALTER TABLE "stellar_attestations" ADD COLUMN     "reference_source" TEXT,
ADD COLUMN     "reference_confirmed_at" TIMESTAMP(3),
ADD COLUMN     "reference_note" TEXT;

-- Backfill: a hash that the audit log shows was returned by a confirmed submit
-- through TUGMA (single signer or two-party) is a confirmed submission reference.
-- Every other existing hash stays unconfirmed until the next sync corroborates it.
UPDATE "stellar_attestations" AS s
SET "reference_source" = 'SUBMISSION', "reference_confirmed_at" = a."timestamp"
FROM "audit_logs" AS a
WHERE a."action" IN ('package:attest', 'package:cosign')
  AND a."entity_id" = s."evidence_package_id"
  AND a."after_state"->>'transaction_hash' = s."transaction_hash"
  AND s."transaction_hash" IS NOT NULL;
