import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { JudgeDAL } from '@/server/dal/judge';
import {
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
} from '@/server/dal/types';

function mapErrorStatus(err: any): number {
  if (err instanceof AuthenticationError || err?.name === 'AuthenticationError') return 401;
  if (err instanceof AuthorizationError || err?.name === 'AuthorizationError') return 403;
  if (err instanceof NotFoundError || err?.name === 'NotFoundError') return 404;
  if (err instanceof ValidationError || err?.name === 'ValidationError') return 400;
  return 500;
}

export async function GET(
  req: NextRequest,
  { params }: { params: { submissionVersionId: string } }
) {
  try {
    const ctx = await resolveRouteSession(req);
    const report = await JudgeDAL.getSubmissionIntegrityReport(
      ctx,
      params.submissionVersionId
    );
    return NextResponse.json({ success: true, data: report });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Failed to load integrity report' },
      { status: mapErrorStatus(err) }
    );
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: { submissionVersionId: string } }
) {
  try {
    const ctx = await resolveRouteSession(req);
    const report = await JudgeDAL.triggerSubmissionIntegrityScan(
      ctx,
      params.submissionVersionId
    );
    return NextResponse.json({ success: true, data: report });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Failed to run integrity scan' },
      { status: mapErrorStatus(err) }
    );
  }
}
