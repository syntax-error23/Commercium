import { randomUUID } from 'crypto';
import { prisma as defaultPrisma } from '../db/client';
import { StorageDriver, FinalizeUploadInput, FinalizeUploadResult, StorageObjectMetadata } from './types';
import { PrismaClient, SubmissionVersionStatus, UploadAttemptStatus } from '@prisma/client';
import { SnapshotCoordinator } from '../backup/snapshot-coordinator';
import { validateOoxmlPackage } from './ooxml-validator';
import { IntegrityWorker } from '../queue/integrity-worker';

export class UploadStateMachine {
  private db: PrismaClient;

  constructor(private storageDriver: StorageDriver, db?: PrismaClient) {
    this.db = db || defaultPrisma;
  }

  /**
   * Finalizes an upload attempt using the Decoupled Three-Phase Commit protocol.
   * Phase 1: Explicit DB Lease acquisition (~2ms) with separated Normal vs Recovery eligibility rules.
   * Phase 2: Storage verification & S3 promotion (I/O, strictly outside DB tx).
   * Phase 3: Atomically fenced DB commit with row-lock lease validation, ownership verification, and stable tie-breaking.
   */
  async finalizeAttempt(input: FinalizeUploadInput): Promise<FinalizeUploadResult> {
    // 0. Quiescence Guard: block upload promotion mutations while coordinated snapshot is active
    await SnapshotCoordinator.assertNotQuiesced(this.db);

    const {
      attemptId,
      quarantineBucket,
      acceptedBucket,
      fileName,
      mimeType,
      isRecovery = false,
      expectedChecksumSha256,
    } = input;
    const leaseToken = randomUUID();

    // =========================================================================
    // Phase 1: Acquire 90s Verification Lease with Explicit Path Rules
    // =========================================================================
    let leaseClaimRows: Array<{
      id: string;
      submissionId: string;
      quarantineKey: string;
      maxBytes: bigint;
      status: UploadAttemptStatus;
      createdAtUtc: Date;
      expiresAtUtc: Date;
      expectedMimeType: string;
    }>;

    if (!isRecovery) {
      // Path A: Normal Claim (Active, unexpired attempt; reclaiming stale verifying lease requires age <= 2h)
      leaseClaimRows = await this.db.$queryRaw<
        Array<{
          id: string;
          submissionId: string;
          quarantineKey: string;
          maxBytes: bigint;
          status: UploadAttemptStatus;
          createdAtUtc: Date;
          expiresAtUtc: Date;
          expectedMimeType: string;
        }>
      >`
        UPDATE "UploadAttempt"
        SET status = 'VERIFYING'::"UploadAttemptStatus",
            "leaseToken" = ${leaseToken},
            "leaseExpiresAtUtc" = NOW() + INTERVAL '90 seconds'
        WHERE id = ${attemptId}
          AND (
            (status IN ('RESERVED'::"UploadAttemptStatus", 'UPLOADING'::"UploadAttemptStatus") AND "expiresAtUtc" > NOW())
            OR (status = 'VERIFYING'::"UploadAttemptStatus" AND "leaseExpiresAtUtc" < NOW() AND "createdAtUtc" >= NOW() - INTERVAL '2 hours')
          )
        RETURNING id, "submissionId", "quarantineKey", "maxBytes", status, "createdAtUtc", "expiresAtUtc", "expectedMimeType";
      `;
    } else {
      // Path B: Disconnection Recovery Claim (Strict 2-hour window from creation)
      leaseClaimRows = await this.db.$queryRaw<
        Array<{
          id: string;
          submissionId: string;
          quarantineKey: string;
          maxBytes: bigint;
          status: UploadAttemptStatus;
          createdAtUtc: Date;
          expiresAtUtc: Date;
          expectedMimeType: string;
        }>
      >`
        UPDATE "UploadAttempt"
        SET status = 'VERIFYING'::"UploadAttemptStatus",
            "leaseToken" = ${leaseToken},
            "leaseExpiresAtUtc" = NOW() + INTERVAL '90 seconds'
        WHERE id = ${attemptId}
          AND "createdAtUtc" >= NOW() - INTERVAL '2 hours'
          AND status NOT IN ('FINALIZED'::"UploadAttemptStatus", 'REJECTED'::"UploadAttemptStatus", 'ABANDONED'::"UploadAttemptStatus")
          AND (
            status = 'EXPIRED'::"UploadAttemptStatus"
            OR (status IN ('RESERVED'::"UploadAttemptStatus", 'UPLOADING'::"UploadAttemptStatus") AND "expiresAtUtc" <= NOW())
            OR (status = 'VERIFYING'::"UploadAttemptStatus" AND "leaseExpiresAtUtc" < NOW())
          )
        RETURNING id, "submissionId", "quarantineKey", "maxBytes", status, "createdAtUtc", "expiresAtUtc", "expectedMimeType";
      `;
    }

    if (!leaseClaimRows || leaseClaimRows.length === 0) {
      // Idempotency check: check if already finalized
      const existing = await this.db.uploadAttempt.findUnique({
        where: { id: attemptId },
        include: { submissionVersion: true },
      });

      if (existing?.status === UploadAttemptStatus.FINALIZED && existing.submissionVersion) {
        // Opportunistic cleanup retry: ensure quarantine object is purged on idempotent retries
        void this.storageDriver.deleteObject(quarantineBucket, existing.quarantineKey).catch(() => {});
        const isCurrent = existing.submissionVersion.status !== SubmissionVersionStatus.SUPERSEDED;
        return {
          status: 'ALREADY_FINALIZED',
          submissionVersionId: existing.submissionVersion.id,
          versionNumber: existing.submissionVersion.versionNumber,
          isCurrentVersion: isCurrent,
        };
      }

      if (existing?.status === UploadAttemptStatus.REJECTED) {
        return {
          status: 'REJECTED',
          rejectionReason: existing.rejectionReason || 'ATTEMPT_ALREADY_REJECTED',
        };
      }

      throw new Error(
        `Upload attempt ${attemptId} is ineligible for ${
          isRecovery ? 'recovery' : 'normal'
        } lease claim (locked, expired beyond 2-hour window, or in terminal state)`
      );
    }

    const claimedAttempt = leaseClaimRows[0];

    // Fetch submission, round, and team metadata
    let round: {
      maxFileSizeBytes: bigint;
      deadlineUtc: Date;
      gracePeriodSeconds: number;
      allowLateSubmissions: boolean;
      allowedMimeTypes?: string[];
    };
    const submissionId = claimedAttempt.submissionId;

    if (
      input.prefetchedSubmission &&
      input.prefetchedSubmission.id === claimedAttempt.submissionId &&
      input.prefetchedSubmission.round
    ) {
      round = input.prefetchedSubmission.round;
    } else {
      const submission = await this.db.teamSubmission.findUniqueOrThrow({
        where: { id: claimedAttempt.submissionId },
        include: { round: true },
      });
      round = submission.round;
    }

    // =========================================================================
    // Phase 2: Storage I/O Outside Database Transaction
    // =========================================================================
    try {
      let storageObj: StorageObjectMetadata | null = null;
      let verifiedSha256: string | null = null;
      let headerBytes: Buffer | null = null;

      // Prefer single-pass inspectObject when supported to collapse HeadObject + GetObject into 1 network round-trip
      if (typeof this.storageDriver.inspectObject === 'function') {
        const inspected = await this.storageDriver.inspectObject(
          quarantineBucket,
          claimedAttempt.quarantineKey,
          undefined,
          8
        );

        if (inspected && inspected.contentLength !== undefined && inspected.lastModified && inspected.versionId) {
          storageObj = {
            versionId: inspected.versionId,
            eTag: inspected.eTag || '',
            contentLength: inspected.contentLength,
            lastModified: inspected.lastModified,
            sha256: inspected.sha256,
          };
          verifiedSha256 = inspected.sha256;
          headerBytes = inspected.headerBytes;
        }
      }

      // Fallback to separate headObject if inspectObject was not supported or did not return full metadata
      if (!storageObj) {
        storageObj = await this.storageDriver.headObject(
          quarantineBucket,
          claimedAttempt.quarantineKey
        );
      }

      if (!storageObj) {
        if (!isRecovery && claimedAttempt.expiresAtUtc > new Date()) {
          // Upload not yet available in S3: release lease back to RESERVED so client can retry
          await this.db.uploadAttempt.updateMany({
            where: { id: attemptId, leaseToken },
            data: { status: UploadAttemptStatus.RESERVED, leaseToken: null, leaseExpiresAtUtc: null },
          });
          return {
            status: 'PENDING_RETRY',
            rejectionReason: 'PAYLOAD_NOT_YET_AVAILABLE_IN_STORAGE',
          };
        }

        const terminalStatus = isRecovery ? UploadAttemptStatus.ABANDONED : UploadAttemptStatus.REJECTED;
        const rejectionReason = isRecovery ? 'RECOVERY_PAYLOAD_NOT_FOUND_IN_STORAGE' : 'QUARANTINE_FILE_NOT_FOUND';
        await this.markTerminal(attemptId, leaseToken, terminalStatus, rejectionReason);
        return {
          status: 'REJECTED',
          rejectionReason,
        };
      }

      // Verify storage object metadata validity
      if (
        !storageObj.lastModified ||
        isNaN(storageObj.lastModified.getTime()) ||
        storageObj.contentLength <= BigInt(0) ||
        !storageObj.versionId
      ) {
        await this.markTerminal(attemptId, leaseToken, UploadAttemptStatus.REJECTED, 'MALFORMED_STORAGE_METADATA');
        await this.storageDriver.deleteObject(quarantineBucket, claimedAttempt.quarantineKey).catch(() => {});
        return { status: 'REJECTED', rejectionReason: 'MALFORMED_STORAGE_METADATA' };
      }

      // Check file size bounds against BOTH attempt maxBytes AND round maxFileSizeBytes
      if (
        storageObj.contentLength > round.maxFileSizeBytes ||
        storageObj.contentLength > claimedAttempt.maxBytes
      ) {
        await this.markTerminal(attemptId, leaseToken, UploadAttemptStatus.REJECTED, 'MAX_FILE_SIZE_EXCEEDED');
        await this.storageDriver.deleteObject(quarantineBucket, claimedAttempt.quarantineKey);
        return { status: 'REJECTED', rejectionReason: 'MAX_FILE_SIZE_EXCEEDED' };
      }

      // Trustworthy SHA-256 Checksum Verification & Magic Bytes Inspection (if not already inspected above)
      if (!verifiedSha256) {
        verifiedSha256 = storageObj.sha256 || null;
      }

      if (!verifiedSha256 && typeof this.storageDriver.inspectObject === 'function') {
        try {
          const inspected = await this.storageDriver.inspectObject(
            quarantineBucket,
            claimedAttempt.quarantineKey,
            storageObj.versionId,
            2048
          );
          if (inspected) {
            verifiedSha256 = inspected.sha256;
            headerBytes = inspected.headerBytes;
          }
        } catch {
          verifiedSha256 = null;
        }
      } else if (!verifiedSha256 && typeof this.storageDriver.computeObjectSha256 === 'function') {
        try {
          verifiedSha256 = await this.storageDriver.computeObjectSha256(
            quarantineBucket,
            claimedAttempt.quarantineKey,
            storageObj.versionId
          );
        } catch {
          verifiedSha256 = null;
        }
      }

      if (!verifiedSha256) {
        await this.markTerminal(attemptId, leaseToken, UploadAttemptStatus.REJECTED, 'CHECKSUM_ABSENT');
        await this.storageDriver.deleteObject(quarantineBucket, claimedAttempt.quarantineKey);
        return { status: 'REJECTED', rejectionReason: 'CHECKSUM_ABSENT' };
      }

      if (expectedChecksumSha256) {
        const expected = expectedChecksumSha256.trim().toLowerCase();
        const actual = verifiedSha256.trim().toLowerCase();
        if (actual !== expected) {
          await this.markTerminal(attemptId, leaseToken, UploadAttemptStatus.REJECTED, 'CHECKSUM_MISMATCH');
          await this.storageDriver.deleteObject(quarantineBucket, claimedAttempt.quarantineKey);
          return { status: 'REJECTED', rejectionReason: 'CHECKSUM_MISMATCH' };
        }
      }

      // Verify magic bytes (PDF or OOXML/ZIP) - only perform separate range-GET if not captured during inspectObject
      if (!headerBytes || headerBytes.length < 8) {
        headerBytes = await this.storageDriver.getRangedBytes(
          quarantineBucket,
          claimedAttempt.quarantineKey,
          storageObj.versionId,
          0,
          Math.min(2047, Math.max(7, Number(storageObj.contentLength) - 1))
        );
      }

      const isPdf = headerBytes.subarray(0, 5).toString('utf-8') === '%PDF-';
      const isZip =
        headerBytes[0] === 0x50 &&
        headerBytes[1] === 0x4b &&
        (headerBytes[2] === 0x03 || headerBytes[2] === 0x05 || headerBytes[2] === 0x07);

      if (!isPdf && !isZip) {
        await this.markTerminal(
          attemptId,
          leaseToken,
          UploadAttemptStatus.REJECTED,
          'CORRUPTED_OR_DISALLOWED_MAGIC_BYTES'
        );
        await this.storageDriver.deleteObject(quarantineBucket, claimedAttempt.quarantineKey);
        return { status: 'REJECTED', rejectionReason: 'CORRUPTED_OR_DISALLOWED_MAGIC_BYTES' };
      }

      // Defense: Verify MIME type agreement with reservation
      if (claimedAttempt.expectedMimeType && mimeType !== claimedAttempt.expectedMimeType) {
        await this.markTerminal(attemptId, leaseToken, UploadAttemptStatus.REJECTED, 'MIME_TYPE_MISMATCH');
        await this.storageDriver.deleteObject(quarantineBucket, claimedAttempt.quarantineKey);
        return { status: 'REJECTED', rejectionReason: 'MIME_TYPE_MISMATCH' };
      }

      // Defense: Verify MIME type is permitted by round
      if (round.allowedMimeTypes && round.allowedMimeTypes.length > 0 && !round.allowedMimeTypes.includes(mimeType)) {
        await this.markTerminal(attemptId, leaseToken, UploadAttemptStatus.REJECTED, 'MIME_TYPE_DISALLOWED');
        await this.storageDriver.deleteObject(quarantineBucket, claimedAttempt.quarantineKey);
        return { status: 'REJECTED', rejectionReason: 'MIME_TYPE_DISALLOWED' };
      }

      // Defense: Verify magic bytes strictly agree with MIME type
      if (mimeType === 'application/pdf' && (!isPdf || isZip)) {
        await this.markTerminal(attemptId, leaseToken, UploadAttemptStatus.REJECTED, 'MAGIC_BYTES_MIME_MISMATCH');
        await this.storageDriver.deleteObject(quarantineBucket, claimedAttempt.quarantineKey);
        return { status: 'REJECTED', rejectionReason: 'MAGIC_BYTES_MIME_MISMATCH' };
      }

      // Defense: Verify OOXML packages strictly conform to ISO/IEC 29500 OpenXML structure
      const isOoxmlClaim =
        mimeType.includes('openxmlformats') ||
        mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
        mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
        mimeType === 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

      if (isOoxmlClaim) {
        if (!isZip || isPdf) {
          await this.markTerminal(attemptId, leaseToken, UploadAttemptStatus.REJECTED, 'MAGIC_BYTES_MIME_MISMATCH');
          await this.storageDriver.deleteObject(quarantineBucket, claimedAttempt.quarantineKey);
          return { status: 'REJECTED', rejectionReason: 'MAGIC_BYTES_MIME_MISMATCH' };
        }

        // Fetch object buffer from quarantine storage for in-memory OOXML package validation
        let ooxmlBuffer: Buffer;
        try {
          if (typeof this.storageDriver.getObject === 'function') {
            ooxmlBuffer = await this.storageDriver.getObject(
              quarantineBucket,
              claimedAttempt.quarantineKey,
              storageObj.versionId
            );
          } else {
            ooxmlBuffer = await this.storageDriver.getRangedBytes(
              quarantineBucket,
              claimedAttempt.quarantineKey,
              storageObj.versionId,
              0,
              Number(storageObj.contentLength) - 1
            );
          }
        } catch {
          await this.markTerminal(attemptId, leaseToken, UploadAttemptStatus.REJECTED, 'STORAGE_READ_ERROR');
          await this.storageDriver.deleteObject(quarantineBucket, claimedAttempt.quarantineKey);
          return { status: 'REJECTED', rejectionReason: 'STORAGE_READ_ERROR' };
        }

        const ooxmlValidation = await validateOoxmlPackage(ooxmlBuffer, mimeType);
        if (!ooxmlValidation.valid) {
          const reason = ooxmlValidation.rejectionReason || 'OOXML_PACKAGE_INVALID';
          await this.markTerminal(attemptId, leaseToken, UploadAttemptStatus.REJECTED, reason);
          await this.storageDriver.deleteObject(quarantineBucket, claimedAttempt.quarantineKey);
          return { status: 'REJECTED', rejectionReason: reason };
        }
      }

      if (
        (mimeType === 'application/zip' || mimeType.includes('zip')) &&
        (!isZip || isPdf)
      ) {
        await this.markTerminal(attemptId, leaseToken, UploadAttemptStatus.REJECTED, 'MAGIC_BYTES_MIME_MISMATCH');
        await this.storageDriver.deleteObject(quarantineBucket, claimedAttempt.quarantineKey);
        return { status: 'REJECTED', rejectionReason: 'MAGIC_BYTES_MIME_MISMATCH' };
      }

      // Authoritative UTC deadline evaluation
      // Effective cutoff = deadlineUtc + gracePeriodSeconds
      const effectiveCutoffMs = round.deadlineUtc.getTime() + round.gracePeriodSeconds * 1000;
      const receiptTimestampMs = storageObj.lastModified.getTime();

      let candidateStatus: SubmissionVersionStatus;
      if (receiptTimestampMs <= effectiveCutoffMs) {
        candidateStatus = SubmissionVersionStatus.ACCEPTED;
      } else if (round.allowLateSubmissions) {
        candidateStatus = SubmissionVersionStatus.LATE;
      } else {
        await this.markTerminal(attemptId, leaseToken, UploadAttemptStatus.REJECTED, 'DEADLINE_EXCEEDED');
        await this.storageDriver.deleteObject(quarantineBucket, claimedAttempt.quarantineKey);
        return { status: 'REJECTED', rejectionReason: 'DEADLINE_EXCEEDED' };
      }

      // Distinct version identifiers: source quarantine vs accepted promoted version
      const quarantineSourceVersionId = storageObj.versionId;
      const destKey = `accepted/submissions/${submissionId}/${attemptId}_${verifiedSha256}.bin`;

      const copyResult = await this.storageDriver.copyObject({
        sourceBucket: quarantineBucket,
        sourceKey: claimedAttempt.quarantineKey,
        sourceVersionId: quarantineSourceVersionId,
        sourceETag: storageObj.eTag,
        destBucket: acceptedBucket,
        destKey,
      });
      const acceptedDestinationVersionId = copyResult.destVersionId;

      // =========================================================================
      // Phase 3: Atomically Fenced Commit via PL/pgSQL Function finalize_submission_attempt
      // Verified metadata is passed directly, eliminating intermediate UPDATE round-trips.
      // =========================================================================
      const finalizeRows = await this.db.$queryRaw<
        Array<{
          o_version_id: string;
          o_version_number: number;
          o_version_status: SubmissionVersionStatus;
          o_is_current: boolean;
        }>
      >`
        SELECT o_version_id, o_version_number, o_version_status, o_is_current
        FROM finalize_submission_attempt(
          ${attemptId},
          ${leaseToken},
          ${submissionId},
          ${destKey},
          ${acceptedDestinationVersionId},
          ${fileName},
          ${mimeType},
          ${quarantineSourceVersionId},
          ${verifiedSha256},
          ${storageObj.contentLength},
          ${storageObj.lastModified}
        );
      `;

      if (!finalizeRows || finalizeRows.length === 0) {
        throw new Error(`Failed to finalize upload attempt ${attemptId}: procedure returned empty result`);
      }

      const res = finalizeRows[0];
      const newVersionId = res.o_version_id;
      const committedVersionNumber = res.o_version_number;
      const finalVersionStatus = res.o_version_status;
      const becomesCurrentVersion = res.o_is_current;

      // Non-blocking fire-and-forget quarantine cleanup (atomic commit already succeeded)
      this.storageDriver.deleteObject(quarantineBucket, claimedAttempt.quarantineKey).catch((cleanupErr) => {
        console.warn(
          `[UploadStateMachine] Non-fatal: failed to delete quarantine object ${claimedAttempt.quarantineKey}:`,
          cleanupErr?.message || cleanupErr
        );
      });

      // Non-blocking fire-and-forget AI integrity scan enqueue
      const integrityWorker = new IntegrityWorker({
        db: this.db,
        storageDriver: this.storageDriver,
        acceptedBucket,
      });
      integrityWorker.enqueueSubmissionCheck(newVersionId).catch((integrityErr) => {
        console.warn(
          `[UploadStateMachine] Non-fatal: failed to enqueue integrity check for ${newVersionId}:`,
          integrityErr?.message || integrityErr
        );
      });

      return {
        status: finalVersionStatus,
        submissionVersionId: newVersionId,
        versionNumber: committedVersionNumber,
        isCurrentVersion: becomesCurrentVersion,
      };
    } catch (err) {
      // Release lease if processing aborted prior to transaction
      await this.db.uploadAttempt
        .updateMany({
          where: { id: attemptId, leaseToken },
          data: {
            leaseToken: null,
            leaseExpiresAtUtc: null,
            status: isRecovery ? UploadAttemptStatus.EXPIRED : UploadAttemptStatus.RESERVED,
          },
        })
        .catch(() => {});
      throw err;
    }
  }

  private async markTerminal(
    attemptId: string,
    leaseToken: string,
    terminalStatus: UploadAttemptStatus,
    rejectionReason?: string
  ): Promise<void> {
    await this.db.uploadAttempt.updateMany({
      where: { id: attemptId, leaseToken },
      data: {
        status: terminalStatus,
        rejectionReason: rejectionReason ?? null,
        leaseToken: null,
        leaseExpiresAtUtc: null,
      },
    });
  }
}
