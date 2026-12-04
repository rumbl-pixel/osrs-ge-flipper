import { NextRequest, NextResponse } from 'next/server';
import {
  checkApiRateLimit,
  enforceSensitiveRouteAuth,
  getClientIp,
} from '@/lib/auth';
import {
  buildLearnedProfile,
  loadFlipbotLearnedProfile,
  saveFlipbotLearnedProfile,
  type FlipbotLearnedProfile,
} from '@/lib/flipbot-memory';
import {
  captureWikiPriceSnapshotToSupabase,
  getEnrichedSuggestions,
  loadPersonalFlipHistoryFromSupabase,
} from '@/lib/suggestion-learning';
import { getSupabaseAdmin } from '@/lib/supabase-fifo';
import type { MembersFilter } from '@/lib/types';

export const runtime = 'nodejs';
export const maxDuration = 60;

interface LearningResult {
  status: 'learned' | 'skipped';
  reason?: string;
  profile: FlipbotLearnedProfile;
}

/**
 * Recomputes the learned profile from the user's Supabase trade history and
 * persists it under `flipbot_learning`. All figures come from the deterministic
 * history aggregate — no model involvement.
 */
async function persistFlipbotLearning(): Promise<LearningResult> {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return {
      status: 'skipped',
      reason: 'Supabase is not configured, so there is no personal history to learn from.',
      profile: await loadFlipbotLearnedProfile(null),
    };
  }

  const history = await loadPersonalFlipHistoryFromSupabase(supabase);
  if (history.totalMatchesAnalyzed === 0) {
    return {
      status: 'skipped',
      reason: 'No completed flips found yet. Log or import trades, then learn again.',
      profile: await loadFlipbotLearnedProfile(supabase),
    };
  }

  const previous = await loadFlipbotLearnedProfile(supabase);
  const learned = buildLearnedProfile(history, previous.epochs);
  try {
    await saveFlipbotLearnedProfile(supabase, learned);
  } catch (err) {
    console.warn(
      'persistFlipbotLearning save failed:',
      err instanceof Error ? err.message : String(err)
    );
    return {
      status: 'learned',
      reason: 'Learned this session, but the profile could not be saved for later sessions.',
      profile: learned,
    };
  }
  return { status: 'learned', profile: learned };
}

const VALID_MEMBERS = new Set<MembersFilter>(['all', 'members', 'f2p']);
const REFRESH_LIMIT = 10;
const REFRESH_WINDOW_MS = 5 * 60 * 1000;
const SNAPSHOT_CAPTURE_LIMIT = 1;
const SNAPSHOT_CAPTURE_WINDOW_MS = 5 * 60 * 1000;

function parseCashStackParam(raw: string | null | undefined): {
  value: number | null;
  error?: string;
} {
  if (raw === null || raw === undefined || raw.trim() === '') {
    return { value: null };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || !Number.isSafeInteger(Math.floor(num)) || num <= 0) {
    return { value: null, error: 'cashStack must be a positive safe integer' };
  }
  return { value: Math.floor(num) };
}

function parseMembersParam(raw: string | null | undefined): {
  value: MembersFilter;
  error?: string;
} {
  const val = (raw?.trim() || 'all') as MembersFilter;
  if (!VALID_MEMBERS.has(val)) {
    return { value: 'all', error: 'members must be one of: all, members, f2p' };
  }
  return { value: val };
}

function parseLimitParam(raw: string | null | undefined): number {
  if (!raw) return 15;
  const num = Number(raw);
  if (!Number.isFinite(num)) return 15;
  return Math.max(1, Math.min(40, Math.floor(num)));
}

export async function GET(req: NextRequest) {
  const auth = await enforceSensitiveRouteAuth({ method: req.method, headers: req.headers });
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error, message: auth.message },
      { status: auth.status, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const { searchParams } = new URL(req.url);

  const cashParsed = parseCashStackParam(searchParams.get('cashStack'));
  if (cashParsed.error) {
    return NextResponse.json({ error: cashParsed.error }, { status: 400 });
  }

  const membersParsed = parseMembersParam(searchParams.get('members'));
  if (membersParsed.error) {
    return NextResponse.json({ error: membersParsed.error }, { status: 400 });
  }

  const limit = parseLimitParam(searchParams.get('limit'));
  const refreshRaw = searchParams.get('refresh')?.trim().toLowerCase();
  const refresh = refreshRaw === '1' || refreshRaw === 'true';

  if (refresh) {
    const clientIp = getClientIp(req.headers);
    const rate = checkApiRateLimit('enriched-refresh', clientIp, {
      limit: REFRESH_LIMIT,
      windowMs: REFRESH_WINDOW_MS,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: 'RATE_LIMITED',
          message: 'Too many enrichment refresh requests. Please wait shortly.',
        },
        {
          status: 429,
          headers: {
            'Retry-After': String(rate.retryAfterSeconds),
            'Cache-Control': 'private, no-store',
          },
        }
      );
    }
  }

  try {
    const payload = await getEnrichedSuggestions({
      cashStack: cashParsed.value,
      members: membersParsed.value,
      limit,
      refresh,
    });
    return NextResponse.json(payload, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to compute enriched suggestions';
    console.error('GET /api/suggestions/enriched failed:', message);
    return NextResponse.json(
      {
        error: 'ENRICHED_SUGGESTIONS_FAILED',
        message: 'Failed to compute enriched suggestions. Please try again.',
      },
      { status: 502, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}

interface EnrichedPostBody {
  action?: 'refresh' | 'capture_snapshot';
  cashStack?: number | null;
  members?: MembersFilter;
  limit?: number;
}

export async function POST(req: NextRequest) {
  const auth = await enforceSensitiveRouteAuth({ method: req.method, headers: req.headers });
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error, message: auth.message },
      { status: auth.status, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const clientIp = getClientIp(req.headers);
  const refreshRate = checkApiRateLimit('enriched-post', clientIp, {
    limit: REFRESH_LIMIT,
    windowMs: REFRESH_WINDOW_MS,
  });
  if (!refreshRate.allowed) {
    return NextResponse.json(
      {
        error: 'RATE_LIMITED',
        message: 'Too many refresh requests. Please wait shortly.',
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(refreshRate.retryAfterSeconds),
          'Cache-Control': 'private, no-store',
        },
      }
    );
  }

  let body: EnrichedPostBody = {};
  try {
    const text = await req.text();
    if (text.trim()) {
      const raw: unknown = JSON.parse(text);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
      }
      body = raw as EnrichedPostBody;
    }
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const action = body.action ?? 'refresh';
  if (action !== 'refresh' && action !== 'capture_snapshot') {
    return NextResponse.json(
      { error: 'action must be "refresh" or "capture_snapshot"' },
      { status: 400 }
    );
  }

  let cashStack: number | null = null;
  if (body.cashStack !== undefined && body.cashStack !== null) {
    if (
      typeof body.cashStack !== 'number' ||
      !Number.isSafeInteger(body.cashStack) ||
      body.cashStack <= 0
    ) {
      return NextResponse.json(
        { error: 'cashStack must be a positive safe integer or null' },
        { status: 400 }
      );
    }
    cashStack = body.cashStack;
  }

  const members: MembersFilter = body.members ?? 'all';
  if (!VALID_MEMBERS.has(members)) {
    return NextResponse.json(
      { error: 'members must be one of: all, members, f2p' },
      { status: 400 }
    );
  }

  const limit =
    typeof body.limit === 'number' && Number.isFinite(body.limit)
      ? Math.max(1, Math.min(40, Math.floor(body.limit)))
      : 15;

  if (action === 'capture_snapshot') {
    const snapRate = checkApiRateLimit('snapshot-capture', 'global', {
      limit: SNAPSHOT_CAPTURE_LIMIT,
      windowMs: SNAPSHOT_CAPTURE_WINDOW_MS,
    });
    if (!snapRate.allowed) {
      return NextResponse.json(
        {
          error: 'RATE_LIMITED',
          message: 'A price snapshot was already captured recently. Please wait 5 minutes.',
        },
        {
          status: 429,
          headers: {
            'Retry-After': String(snapRate.retryAfterSeconds),
            'Cache-Control': 'private, no-store',
          },
        }
      );
    }
  }

  try {
    const snapshotCapture =
      action === 'capture_snapshot'
        ? await captureWikiPriceSnapshotToSupabase()
        : null;

    const payload = await getEnrichedSuggestions({
      cashStack,
      members,
      limit,
      refresh: true,
    });

    // "Learn & Refresh": recompute and persist what the user's own flip history
    // says about how Flipbot should advise them. Deterministic (no LLM); chat
    // reads this back on the next message.
    const learning = await persistFlipbotLearning();

    return NextResponse.json(
      {
        ...payload,
        snapshotCapture,
        learning,
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to refresh enriched suggestions';
    console.error('POST /api/suggestions/enriched failed:', message);
    return NextResponse.json(
      {
        error: 'ENRICHED_SUGGESTIONS_FAILED',
        message: 'Failed to refresh enriched suggestions. Please try again.',
      },
      { status: 502, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
