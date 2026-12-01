-- CreateEnum
CREATE TYPE "IntegrityCheckStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "SubmissionIntegrityCheck" (
    "id" TEXT NOT NULL,
    "submissionVersionId" TEXT NOT NULL,
    "status" "IntegrityCheckStatus" NOT NULL DEFAULT 'PENDING',
    "provider" TEXT NOT NULL,
    "aiProbability" DECIMAL(5,2),
    "flagged" BOOLEAN NOT NULL DEFAULT false,
    "segmentsJson" JSONB,
    "extractedCharCount" INTEGER,
    "errorMessage" TEXT,
    "checkedAtUtc" TIMESTAMPTZ,
    "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAtUtc" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "SubmissionIntegrityCheck_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SubmissionIntegrityCheck_aiProbability_bounds" CHECK ("aiProbability" IS NULL OR ("aiProbability" >= 0 AND "aiProbability" <= 100))
);

-- CreateIndex
CREATE UNIQUE INDEX "SubmissionIntegrityCheck_submissionVersionId_key" ON "SubmissionIntegrityCheck"("submissionVersionId");

-- CreateIndex
CREATE INDEX "SubmissionIntegrityCheck_status_createdAtUtc_idx" ON "SubmissionIntegrityCheck"("status", "createdAtUtc");

-- AddForeignKey
ALTER TABLE "SubmissionIntegrityCheck" ADD CONSTRAINT "SubmissionIntegrityCheck_submissionVersionId_fkey" FOREIGN KEY ("submissionVersionId") REFERENCES "SubmissionVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
