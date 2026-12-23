-- Archive-based reference recovery (Sprint 2, Deliverable 2). Additive: new
-- nullable columns and a new table; no existing row or column changes.

-- AlterTable
ALTER TABLE "stellar_attestations" ADD COLUMN     "reference_import_id" TEXT,
ADD COLUMN     "reference_archive_sha256" TEXT,
ADD COLUMN     "reference_event_id" TEXT,
ADD COLUMN     "reference_corroborated_by" TEXT;

-- CreateTable
CREATE TABLE "stellar_reference_imports" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "archive_format" TEXT NOT NULL,
    "archive_version" TEXT,
    "archive_sha256" TEXT NOT NULL,
    "trusted" BOOLEAN NOT NULL,
    "imported_by" TEXT NOT NULL,
    "imported_by_name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "summary" JSONB NOT NULL,
    "results" JSONB NOT NULL,

    CONSTRAINT "stellar_reference_imports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "stellar_reference_imports_organization_id_created_at_idx" ON "stellar_reference_imports"("organization_id", "created_at");
