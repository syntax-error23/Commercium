import { IntegrityCheckStatus, PrismaClient } from '@prisma/client';
import { prisma } from '../db/client';
import { S3StorageDriver } from '../storage/s3-driver';
import { StorageDriver } from '../upload/types';
import { extractTextFromBuffer } from '../integrity/text-extractor';
import { createIntegrityProvider } from '../integrity/provider-factory';
import { IntegrityDetectorProvider } from '../integrity/types';

export interface IntegrityProcessResult {
  submissionVersionId: string;
  status: IntegrityCheckStatus;
  aiProbability: number | null;
  flagged: boolean;
  provider: string;
  errorMessage?: string | null;
}

export class IntegrityWorker {
  private readonly db: PrismaClient;
  private readonly storageDriver: StorageDriver;
  private readonly providerOverride?: IntegrityDetectorProvider;
  private readonly acceptedBucket: string;

  constructor(options?: {
    db?: PrismaClient;
    storageDriver?: StorageDriver;
    provider?: IntegrityDetectorProvider;
    acceptedBucket?: string;
  }) {
    this.db = options?.db || prisma;
    this.storageDriver = options?.storageDriver || new S3StorageDriver();
    this.providerOverride = options?.provider;
    this.acceptedBucket =
      options?.acceptedBucket || process.env.S3_ACCEPTED_BUCKET || 'commercium-accepted';
  }

  /**
   * Idempotently enqueues a submission version for background AI integrity scanning
   * and schedules non-blocking execution in Node.js runtimes.
   */
  async enqueueSubmissionCheck(submissionVersionId: string): Promise<void> {
    await this.db.submissionIntegrityCheck.upsert({
      where: { submissionVersionId },
      create: {
        submissionVersionId,
        status: IntegrityCheckStatus.PENDING,
        provider: this.providerOverride?.name || 'pending',
      },
      update: {},
    });

    // Skip automatic background spawn inside Vitest unless explicitly processed
    if (process.env.VITEST) {
      return;
    }

    setImmediate(() => {
      void this.processSubmissionCheck(submissionVersionId).catch((err) => {
        console.warn(
          `[IntegrityWorker] Background check failed for version ${submissionVersionId}:`,
          err?.message || err
        );
      });
    });
  }

  /**
   * Atomically claims and processes a SubmissionIntegrityCheck.
   */
  async processSubmissionCheck(
    submissionVersionId: string,
    options?: { force?: boolean }
  ): Promise<IntegrityProcessResult | null> {
    // Ensure a row exists if triggered directly on an older submission
    await this.db.submissionIntegrityCheck.upsert({
      where: { submissionVersionId },
      create: {
        submissionVersionId,
        status: IntegrityCheckStatus.PENDING,
        provider: this.providerOverride?.name || 'pending',
      },
      update: {},
    });

    const eligibleStatuses = options?.force
      ? [
          IntegrityCheckStatus.PENDING,
          IntegrityCheckStatus.FAILED,
          IntegrityCheckStatus.COMPLETED,
        ]
      : [IntegrityCheckStatus.PENDING];

    const claimed = await this.db.submissionIntegrityCheck.updateMany({
      where: {
        submissionVersionId,
        status: { in: eligibleStatuses },
      },
      data: {
        status: IntegrityCheckStatus.PROCESSING,
        errorMessage: null,
      },
    });

    if (claimed.count === 0) {
      return null;
    }

    try {
      const version = await this.db.submissionVersion.findUnique({
        where: { id: submissionVersionId },
        select: {
          id: true,
          acceptedObjectKey: true,
          acceptedVersionId: true,
          fileName: true,
          mimeType: true,
        },
      });

      if (!version) {
        throw new Error(`SubmissionVersion ${submissionVersionId} not found`);
      }

      if (!this.storageDriver.getObject) {
        throw new Error('Configured storage driver does not support getObject');
      }

      const fileBuffer = await this.storageDriver.getObject(
        this.acceptedBucket,
        version.acceptedObjectKey,
        version.acceptedVersionId
      );

      const extractedText = await extractTextFromBuffer(
        fileBuffer,
        version.mimeType,
        version.fileName
      );

      if (extractedText.trim().length < 20) {
        throw new Error(
          'Insufficient extractable text in document (e.g. image-only PDF or empty file)'
        );
      }

      const provider = this.providerOverride || createIntegrityProvider();
      const analysis = await provider.analyzeText(extractedText, {
        fileName: version.fileName,
        mimeType: version.mimeType,
      });

      const updated = await this.db.submissionIntegrityCheck.update({
        where: { submissionVersionId },
        data: {
          status: IntegrityCheckStatus.COMPLETED,
          provider: analysis.providerName,
          aiProbability: analysis.aiProbability,
          flagged: analysis.flagged,
          segmentsJson: analysis.segments as unknown as object,
          extractedCharCount: extractedText.length,
          checkedAtUtc: new Date(),
          errorMessage: null,
        },
      });

      return {
        submissionVersionId,
        status: updated.status,
        aiProbability: updated.aiProbability !== null ? Number(updated.aiProbability) : null,
        flagged: updated.flagged,
        provider: updated.provider,
      };
    } catch (err: any) {
      const message = String(err?.message || err || 'Integrity analysis failed').slice(0, 500);
      const failed = await this.db.submissionIntegrityCheck.update({
        where: { submissionVersionId },
        data: {
          status: IntegrityCheckStatus.FAILED,
          errorMessage: message,
          checkedAtUtc: new Date(),
        },
      });

      return {
        submissionVersionId,
        status: failed.status,
        aiProbability: null,
        flagged: false,
        provider: failed.provider,
        errorMessage: failed.errorMessage,
      };
    }
  }

  /**
   * Sweeps pending integrity checks (used by worker loops or scheduled cron).
   */
  async processPendingChecks(limit: number = 10): Promise<IntegrityProcessResult[]> {
    const pending = await this.db.submissionIntegrityCheck.findMany({
      where: { status: IntegrityCheckStatus.PENDING },
      orderBy: { createdAtUtc: 'asc' },
      take: limit,
      select: { submissionVersionId: true },
    });

    const results: IntegrityProcessResult[] = [];
    for (const row of pending) {
      const res = await this.processSubmissionCheck(row.submissionVersionId);
      if (res) results.push(res);
    }
    return results;
  }
}
