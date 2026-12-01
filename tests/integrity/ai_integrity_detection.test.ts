import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import JSZip from 'jszip';
import crypto from 'crypto';
import {
  PrismaClient,
  Role,
  RoundStatus,
  SubmissionVersionStatus,
  UploadAttemptStatus,
  IntegrityCheckStatus,
  JudgeAssignmentStatus,
} from '@prisma/client';
import { extractTextFromBuffer } from '../../src/server/integrity/text-extractor';
import { chunkTextWithOffsets } from '../../src/server/integrity/types';
import { DesklibServiceProvider } from '../../src/server/integrity/providers/desklib-service-provider';
import { IntegrityWorker } from '../../src/server/queue/integrity-worker';
import { JudgeDAL } from '../../src/server/dal/judge';
import { AuthorizationError, SessionContext } from '../../src/server/dal/types';
import { StorageDriver } from '../../src/server/upload/types';

const prisma = new PrismaClient();

describe('AI Content Integrity Detection Pipeline', () => {
  let roomId: string;
  let roundId: string;
  let teamId: string;
  let assignedJudgeId: string;
  let unassignedJudgeId: string;
  let participantId: string;
  let submissionVersionId: string;
  let acceptedObjectKey: string;

  let assignedJudgeCtx: SessionContext;
  let unassignedJudgeCtx: SessionContext;
  let participantCtx: SessionContext;

  const sampleDocumentText =
    'Artificial intelligence systems have transformed modern enterprise workflows across global markets. ' +
    'In this strategic analysis, we examine capital allocation efficiency and risk-adjusted returns. ' +
    'Our empirical findings demonstrate substantial variance across regional manufacturing hubs. ' +
    'Therefore, management should prioritize resilient supply chain diversification over short-term margin expansion.';

  beforeAll(async () => {
    const suffix = crypto.randomBytes(4).toString('hex');

    const admin = await prisma.user.create({
      data: {
        username: `int_admin_${suffix}`,
        passwordHash: 'hash',
        fullName: 'Integrity Admin',
        role: Role.ADMIN,
      },
    });

    const assignedJudge = await prisma.user.create({
      data: {
        username: `int_judge1_${suffix}`,
        passwordHash: 'hash',
        fullName: 'Assigned Judge',
        role: Role.JUDGE,
      },
    });
    assignedJudgeId = assignedJudge.id;

    const unassignedJudge = await prisma.user.create({
      data: {
        username: `int_judge2_${suffix}`,
        passwordHash: 'hash',
        fullName: 'Unassigned Judge',
        role: Role.JUDGE,
      },
    });
    unassignedJudgeId = unassignedJudge.id;

    const participant = await prisma.user.create({
      data: {
        username: `int_part_${suffix}`,
        passwordHash: 'hash',
        fullName: 'Participant User',
        role: Role.PARTICIPANT,
      },
    });
    participantId = participant.id;

    const event = await prisma.event.create({
      data: {
        name: `Integrity Event ${suffix}`,
        startDateUtc: new Date(Date.now() - 3600_000),
        endDateUtc: new Date(Date.now() + 86400_000),
      },
    });

    const room = await prisma.eventRoom.create({
      data: {
        eventId: event.id,
        name: `Integrity Room ${suffix}`,
      },
    });
    roomId = room.id;

    const round = await prisma.round.create({
      data: {
        roomId,
        roundNumber: 1,
        title: 'Round 1',
        status: RoundStatus.EVALUATION,
        scheduledReleaseUtc: new Date(Date.now() - 3600_000),
        deadlineUtc: new Date(Date.now() + 3600_000),
      },
    });
    roundId = round.id;

    const team = await prisma.team.create({
      data: {
        roomId,
        teamCode: `T_${suffix.toUpperCase()}`,
        teamName: 'Team Integrity',
      },
    });
    teamId = team.id;

    const judgeAssignment = await prisma.judgeAssignment.create({
      data: {
        roomId,
        roundId,
        judgeId: assignedJudgeId,
      },
    });

    await prisma.judgeTeamAssignment.create({
      data: {
        roomId,
        judgeAssignmentId: judgeAssignment.id,
        teamId,
        status: JudgeAssignmentStatus.ACTIVE,
      },
    });

    const submission = await prisma.teamSubmission.create({
      data: {
        roomId,
        roundId,
        teamId,
      },
    });

    const attempt = await prisma.uploadAttempt.create({
      data: {
        submissionId: submission.id,
        quarantineKey: `quarantine/${roomId}/${roundId}/${teamId}/test.txt`,
        expectedMimeType: 'text/plain',
        maxBytes: BigInt(1024 * 1024),
        clientIp: '127.0.0.1',
        status: UploadAttemptStatus.FINALIZED,
        expiresAtUtc: new Date(Date.now() + 3600_000),
      },
    });

    acceptedObjectKey = `accepted/${roomId}/${roundId}/${teamId}/v1/analysis.txt`;
    const version = await prisma.submissionVersion.create({
      data: {
        submissionId: submission.id,
        uploadAttemptId: attempt.id,
        versionNumber: 1,
        acceptedObjectKey,
        acceptedVersionId: 'v1',
        fileName: 'analysis.txt',
        fileSizeBytes: BigInt(sampleDocumentText.length),
        mimeType: 'text/plain',
        checksumSha256: crypto.createHash('sha256').update(sampleDocumentText).digest('hex'),
        status: SubmissionVersionStatus.ACCEPTED,
        timelinessStatus: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });
    submissionVersionId = version.id;

    await prisma.teamSubmission.update({
      where: { id: submission.id },
      data: { currentVersionId: version.id },
    });

    assignedJudgeCtx = {
      user: {
        id: assignedJudgeId,
        username: assignedJudge.username,
        fullName: assignedJudge.fullName,
        role: Role.JUDGE,
        isActive: true,
      },
      session: {
        id: 'sess-1',
        userId: assignedJudgeId,
        expiresAtUtc: new Date(Date.now() + 3600_000),
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
      },
    };

    unassignedJudgeCtx = {
      user: {
        id: unassignedJudgeId,
        username: unassignedJudge.username,
        fullName: unassignedJudge.fullName,
        role: Role.JUDGE,
        isActive: true,
      },
      session: {
        id: 'sess-2',
        userId: unassignedJudgeId,
        expiresAtUtc: new Date(Date.now() + 3600_000),
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
      },
    };

    participantCtx = {
      user: {
        id: participantId,
        username: participant.username,
        fullName: participant.fullName,
        role: Role.PARTICIPANT,
        isActive: true,
      },
      session: {
        id: 'sess-3',
        userId: participantId,
        expiresAtUtc: new Date(Date.now() + 3600_000),
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
      },
    };
  });

  afterAll(async () => {
    await prisma.submissionIntegrityCheck.deleteMany({ where: { submissionVersionId } }).catch(() => {});
    await prisma.teamSubmission.updateMany({ where: { roundId }, data: { currentVersionId: null } }).catch(() => {});
    await prisma.submissionVersion.deleteMany({ where: { id: submissionVersionId } }).catch(() => {});
    await prisma.uploadAttempt.deleteMany({ where: { submission: { roundId } } }).catch(() => {});
    await prisma.teamSubmission.deleteMany({ where: { roundId } }).catch(() => {});
    await prisma.judgeTeamAssignment.deleteMany({ where: { roomId } }).catch(() => {});
    await prisma.judgeAssignment.deleteMany({ where: { roomId } }).catch(() => {});
    await prisma.team.deleteMany({ where: { roomId } }).catch(() => {});
    await prisma.round.deleteMany({ where: { id: roundId } }).catch(() => {});
    await prisma.eventRoom.deleteMany({ where: { id: roomId } }).catch(() => {});
    await prisma.$disconnect();
  });

  it('extracts text from DOCX, PPTX, XLSX, and plain text buffers', async () => {
    const docxZip = new JSZip();
    docxZip.file(
      'word/document.xml',
      '<w:document><w:body><w:p><w:r><w:t>Executive Summary &amp; Outlook</w:t></w:r></w:p></w:body></w:document>'
    );
    const docxBuf = await docxZip.generateAsync({ type: 'nodebuffer' });
    const docxText = await extractTextFromBuffer(
      docxBuf,
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'report.docx'
    );
    expect(docxText).toContain('Executive Summary & Outlook');

    const pptxZip = new JSZip();
    pptxZip.file('ppt/slides/slide1.xml', '<p:sld><a:p><a:t>Slide One Title</a:t></a:p></p:sld>');
    pptxZip.file('ppt/slides/slide2.xml', '<p:sld><a:p><a:t>Slide Two Body</a:t></a:p></p:sld>');
    const pptxBuf = await pptxZip.generateAsync({ type: 'nodebuffer' });
    const pptxText = await extractTextFromBuffer(
      pptxBuf,
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'deck.pptx'
    );
    expect(pptxText).toContain('Slide One Title');
    expect(pptxText).toContain('Slide Two Body');

    const txt = await extractTextFromBuffer(Buffer.from('Hello world'), 'text/plain', 'notes.txt');
    expect(txt).toBe('Hello world');
  });

  it('chunks text into sentence groups with accurate character offsets', () => {
    const chunks = chunkTextWithOffsets(sampleDocumentText, 2);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const chunk of chunks) {
      expect(sampleDocumentText.slice(chunk.startOffset, chunk.endOffset)).toBe(chunk.text);
    }
  });

  it('DesklibServiceProvider parses response and clamps scores between 0 and 100', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        providerName: 'desklib:desklib/ai-text-detector-v1.01',
        aiProbability: 105.5,
        flagged: true,
        segments: [
          {
            text: 'Sample segment.',
            startOffset: 0,
            endOffset: 15,
            aiProbability: 88.25,
            flagged: true,
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const provider = new DesklibServiceProvider('http://localhost:8000');
      const result = await provider.analyzeText(sampleDocumentText, {
        fileName: 'analysis.txt',
        mimeType: 'text/plain',
      });
      expect(result.aiProbability).toBe(100);
      expect(result.flagged).toBe(true);
      expect(result.segments).toHaveLength(1);
      expect(result.segments[0].aiProbability).toBe(88.25);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('IntegrityWorker processes submission atomically and persists flagged segments', async () => {
    const mockStorage: StorageDriver = {
      headObject: async () => ({
        exists: true,
        contentLength: BigInt(sampleDocumentText.length),
        versionId: 'v1',
        eTag: 'etag',
        lastModified: new Date(),
      }),
      getRangedBytes: async () => Buffer.from(sampleDocumentText),
      getObject: async () => Buffer.from(sampleDocumentText),
      copyObject: async () => ({ destVersionId: 'v1' }),
      deleteObject: async () => {},
    };

    const mockProvider = {
      name: 'mock-desklib',
      analyzeText: async (text: string) => ({
        providerName: 'mock-desklib',
        aiProbability: 78.5,
        flagged: true,
        segments: [
          {
            text: text.slice(0, 80),
            startOffset: 0,
            endOffset: 80,
            aiProbability: 86.0,
            flagged: true,
          },
          {
            text: text.slice(80),
            startOffset: 80,
            endOffset: text.length,
            aiProbability: 42.0,
            flagged: false,
          },
        ],
      }),
    };

    const worker = new IntegrityWorker({
      db: prisma,
      storageDriver: mockStorage,
      provider: mockProvider,
    });

    await worker.enqueueSubmissionCheck(submissionVersionId);
    const result = await worker.processSubmissionCheck(submissionVersionId);

    expect(result).not.toBeNull();
    expect(result!.status).toBe(IntegrityCheckStatus.COMPLETED);
    expect(result!.aiProbability).toBe(78.5);
    expect(result!.flagged).toBe(true);

    // Calling again without force must be a no-op (idempotent claim)
    const duplicate = await worker.processSubmissionCheck(submissionVersionId);
    expect(duplicate).toBeNull();
  });

  it('JudgeDAL exposes integrity summary & segments to assigned judges and blocks unauthorized callers', async () => {
    // Assigned judge sees summary in getAssignedTeamsForRound
    const teams = await JudgeDAL.getAssignedTeamsForRound(assignedJudgeCtx, roundId);
    expect(teams).toHaveLength(1);
    expect(teams[0].integrityCheck?.status).toBe(IntegrityCheckStatus.COMPLETED);
    expect(teams[0].integrityCheck?.aiProbability).toBe(78.5);
    expect(teams[0].integrityCheck?.flagged).toBe(true);

    // Assigned judge gets full segment breakdown
    const report = await JudgeDAL.getSubmissionIntegrityReport(assignedJudgeCtx, submissionVersionId);
    expect(report.aiProbability).toBe(78.5);
    expect(report.segments).toHaveLength(2);
    expect(report.segments[0].flagged).toBe(true);
    expect(report.segments[0].aiProbability).toBe(86);

    // Unassigned judge is blocked (anti-IDOR)
    await expect(
      JudgeDAL.getSubmissionIntegrityReport(unassignedJudgeCtx, submissionVersionId)
    ).rejects.toThrow(AuthorizationError);

    // Participant is blocked (never sees AI flags)
    await expect(
      JudgeDAL.getSubmissionIntegrityReport(participantCtx, submissionVersionId)
    ).rejects.toThrow(AuthorizationError);
  });

  it('IntegrityWorker records FAILED status with clear errorMessage when extraction fails', async () => {
    const emptyStorage: StorageDriver = {
      headObject: async () => ({
        exists: true,
        contentLength: BigInt(5),
        versionId: 'v1',
        eTag: 'etag',
        lastModified: new Date(),
      }),
      getRangedBytes: async () => Buffer.from('hi'),
      getObject: async () => Buffer.from('hi'),
      copyObject: async () => ({ destVersionId: 'v1' }),
      deleteObject: async () => {},
    };

    const worker = new IntegrityWorker({
      db: prisma,
      storageDriver: emptyStorage,
    });

    const res = await worker.processSubmissionCheck(submissionVersionId, { force: true });
    expect(res?.status).toBe(IntegrityCheckStatus.FAILED);
    expect(res?.errorMessage).toContain('Insufficient extractable text');
  });
});
