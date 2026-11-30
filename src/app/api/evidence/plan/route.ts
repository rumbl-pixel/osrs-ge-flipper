import { NextRequest, NextResponse } from 'next/server';
import {
  EvidenceBridgeError,
  readEvidenceStatus,
  runEvidencePlan,
  type EvidencePlanRequest,
  type EvidencePlanResponse,
} from '@/lib/evidence-bridge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

let lastPlanCache: EvidencePlanResponse | null = null;

const SERVERLESS_UNAVAILABLE_ERROR =
  'Evidence Bot requires the local Python engine (not available on Vercel serverless).';

export async function GET() {
  try {
    const status = readEvidenceStatus();
    if (!status.repoReady) {
      return NextResponse.json(
        { ok: false, error: SERVERLESS_UNAVAILABLE_ERROR },
        { status: 503 }
      );
    }
    return NextResponse.json({
      ok: true,
      status,
      lastPlan: lastPlanCache,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to inspect Evidence Flipper status';
    return NextResponse.json({ ok: false, error: 'STATUS_FAILED', message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const status = readEvidenceStatus();
  if (!status.repoReady) {
    return NextResponse.json(
      { ok: false, error: SERVERLESS_UNAVAILABLE_ERROR },
      { status: 503 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'INVALID_JSON', message: 'Request body must be valid JSON.' },
      { status: 400 }
    );
  }

  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return NextResponse.json(
      { ok: false, error: 'INVALID_BODY', message: 'Request body must be a JSON object.' },
      { status: 400 }
    );
  }

  const body = rawBody as Partial<EvidencePlanRequest>;

  try {
    const plan = await runEvidencePlan(body);
    lastPlanCache = plan;
    return NextResponse.json(plan);
  } catch (err) {
    if (err instanceof EvidenceBridgeError) {
      return NextResponse.json(
        { ok: false, error: err.code, message: err.message },
        { status: err.statusCode }
      );
    }
    const message = err instanceof Error ? err.message : 'Failed to generate Evidence Flipper plan';
    return NextResponse.json({ ok: false, error: 'PLAN_FAILED', message }, { status: 502 });
  }
}
