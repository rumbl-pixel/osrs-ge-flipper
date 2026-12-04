import { NextRequest, NextResponse } from 'next/server';
import {
  checkApiRateLimit,
  enforceSensitiveRouteAuth,
  getClientIp,
} from '@/lib/auth';
import { fetchMarketSnapshot } from '@/lib/wiki-api';
import {
  buildPlan,
  PlanEngineError,
  type PlanRequest,
  type PlanResponse,
} from '@/lib/plan-engine';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const PLAN_IP_LIMIT = 20;
const PLAN_IP_WINDOW_MS = 5 * 60 * 1000;

interface PlanGenerateBody extends Partial<PlanRequest> {
  refresh?: boolean;
}

function sanitizeRequest(body: PlanGenerateBody): Partial<PlanRequest> {
  return {
    cashStack: body.cashStack,
    horizon: body.horizon,
    strategy: body.strategy,
    risk: body.risk,
    maxNewSlots: body.maxNewSlots,
    intentMode: body.intentMode,
    maxPriceImprovementPct: body.maxPriceImprovementPct,
    sellWalkDownPct: body.sellWalkDownPct,
    reservePct: body.reservePct,
  };
}

export async function POST(req: NextRequest) {
  const auth = await enforceSensitiveRouteAuth({ method: req.method, headers: req.headers });
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.error, message: auth.message },
      { status: auth.status, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const ipRate = checkApiRateLimit('plan-generate', getClientIp(req.headers), {
    limit: PLAN_IP_LIMIT,
    windowMs: PLAN_IP_WINDOW_MS,
  });
  if (!ipRate.allowed) {
    return NextResponse.json(
      {
        ok: false,
        error: 'RATE_LIMITED',
        message: 'Too many plan requests. Please wait a moment.',
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(ipRate.retryAfterSeconds),
          'Cache-Control': 'private, no-store',
        },
      }
    );
  }

  let body: PlanGenerateBody;
  try {
    const raw: unknown = await req.json();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return NextResponse.json(
        { ok: false, error: 'INVALID_BODY', message: 'Request body must be a JSON object.' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }
    body = raw as PlanGenerateBody;
  } catch {
    return NextResponse.json(
      { ok: false, error: 'INVALID_JSON', message: 'Request body must be valid JSON.' },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  try {
    const snapshot = await fetchMarketSnapshot();
    const plan: PlanResponse = buildPlan({
      request: sanitizeRequest(body),
      items: snapshot.items,
    });

    return NextResponse.json(
      {
        ...plan,
        engineSource: 'ts',
        snapshotUpdatedAt: snapshot.updatedAt,
        universeSize: snapshot.totalItems,
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    if (err instanceof PlanEngineError) {
      return NextResponse.json(
        { ok: false, error: err.code, message: err.message },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }
    console.error(
      'POST /api/plan/generate failed:',
      err instanceof Error ? err.message : String(err)
    );
    return NextResponse.json(
      {
        ok: false,
        error: 'PLAN_GENERATE_FAILED',
        message: 'Failed to generate a deterministic plan. Check server logs.',
      },
      { status: 502, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
