import { NextRequest, NextResponse } from 'next/server';
import { enforceSensitiveRouteAuth } from '@/lib/auth';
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
const LAST_PLAN_CACHE_TTL_MS = 10 * 60 * 1000;
let lastPlanCachedAt = 0;

function getFreshLastPlan(): EvidencePlanResponse | null {
  if (!lastPlanCache) return null;
  if (Date.now() - lastPlanCachedAt > LAST_PLAN_CACHE_TTL_MS) return null;
  return lastPlanCache;
}

const SERVERLESS_UNAVAILABLE_ERROR =
  'Evidence Bot requires the local Python engine (not available on Vercel serverless).';

export async function GET(req: NextRequest) {
  const auth = await enforceSensitiveRouteAuth({ method: req.method, headers: req.headers });
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.error, message: auth.message },
      { status: auth.status, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  try {
    const status = readEvidenceStatus();
    if (!status.repoReady) {
      return NextResponse.json(
        {
          ok: false,
          error: SERVERLESS_UNAVAILABLE_ERROR,
          message: SERVERLESS_UNAVAILABLE_ERROR,
        },
        { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }
    return NextResponse.json(
      {
        ok: true,
        status,
        lastPlan: getFreshLastPlan(),
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    console.error(
      'GET /api/evidence/plan status check failed:',
      err instanceof Error ? err.message : String(err)
    );
    return NextResponse.json(
      {
        ok: false,
        error: 'STATUS_FAILED',
        message: 'Failed to inspect Evidence Flipper status.',
      },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await enforceSensitiveRouteAuth({ method: req.method, headers: req.headers });
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.error, message: auth.message },
      { status: auth.status, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  try {
    const status = readEvidenceStatus();
    if (!status.repoReady) {
      return NextResponse.json(
        {
          ok: false,
          error: SERVERLESS_UNAVAILABLE_ERROR,
          message: SERVERLESS_UNAVAILABLE_ERROR,
        },
        { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }
  } catch (err) {
    console.error(
      'POST /api/evidence/plan status check failed:',
      err instanceof Error ? err.message : String(err)
    );
    return NextResponse.json(
      {
        ok: false,
        error: 'STATUS_FAILED',
        message: 'Failed to inspect Evidence Flipper status.',
      },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } }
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
    lastPlanCachedAt = Date.now();
    return NextResponse.json(plan, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (err) {
    if (err instanceof EvidenceBridgeError) {
      // Return client-safe validation/400/503 errors verbatim; sanitize raw subprocess 5xx errors
      const safeMessage =
        err.statusCode < 500 || err.statusCode === 503
          ? err.message
          : 'Evidence planner execution failed. Check local server logs for details.';
      if (err.statusCode >= 500) {
        console.error(`POST /api/evidence/plan [${err.code}]:`, err.message);
      }
      return NextResponse.json(
        { ok: false, error: err.code, message: safeMessage },
        { status: err.statusCode, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }
    console.error(
      'POST /api/evidence/plan failed:',
      err instanceof Error ? err.message : String(err)
    );
    return NextResponse.json(
      {
        ok: false,
        error: 'PLAN_FAILED',
        message: 'Failed to generate Evidence Flipper plan. Check server logs.',
      },
      { status: 502, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
