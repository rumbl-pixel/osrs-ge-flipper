import { NextRequest, NextResponse } from 'next/server';
import {
  AI_SUGGESTION_JSON_SCHEMA,
  AI_SYSTEM_INSTRUCTION,
  buildGeminiFlipPrompt,
  selectAiCandidates,
  verifyAiSuggestions,
  type AiSuggestResponseWithTelemetry,
  type RawGeminiSuggestPayload,
} from '@/lib/ai-advisor';
import {
  hasAnyAiProvider,
  loadAiProviderSettings,
  runAiProvider,
} from '@/lib/ai/aiProviders';
import {
  getDefaultGeminiModel,
  stripMarkdownJsonFences,
} from '@/lib/ai-chat';
import {
  checkApiRateLimit,
  enforceSensitiveRouteAuth,
  getClientIp,
} from '@/lib/auth';
import { enrichMarketCandidates } from '@/lib/suggestion-learning';
import { getSupabaseAdmin } from '@/lib/supabase-fifo';
import type {
  AiSuggestRequest,
  FlipTimeframe,
  MembersFilter,
  RiskProfile,
  TimeseriesPoint,
  TimeseriesTimestep,
} from '@/lib/types';
import { fetchMarketSnapshot } from '@/lib/wiki-api';

export const runtime = 'nodejs';
export const maxDuration = 60;

const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_SUGGEST_CACHE_ENTRIES = 64;
const GEMINI_TIMEOUT_MS = 45_000;
const FAST_TIMESERIES_TIMEOUT_MS = 3_500;
const MAX_ENRICH_ITEMS = 10;
const MAX_PROMPT_CANDIDATES = 18;

const WIKI_API_BASE = 'https://prices.runescape.wiki/api/v1/osrs';
const WIKI_USER_AGENT = 'osrs-ge-flipper-personal/0.1 (ai advisor enrichment)';

const IP_REQUEST_LIMIT = 15;
const IP_REQUEST_WINDOW_MS = 15 * 60 * 1000;
const IP_GEMINI_CALL_LIMIT = 5;
const IP_GEMINI_CALL_WINDOW_MS = 10 * 60 * 1000;
const GLOBAL_GEMINI_CALL_LIMIT = 20;
const GLOBAL_GEMINI_CALL_WINDOW_MS = 60 * 60 * 1000;

const VALID_TIMEFRAMES = new Set<FlipTimeframe>(['active', '4h', '8h', '12h', 'overnight']);
const VALID_RISKS = new Set<RiskProfile>(['safe', 'balanced', 'aggressive']);
const VALID_MEMBERS = new Set<MembersFilter>(['all', 'members', 'f2p']);

const suggestCache = new Map<
  string,
  { expiresAt: number; payload: AiSuggestResponseWithTelemetry }
>();

function pruneSuggestCache(now: number): void {
  for (const [key, entry] of suggestCache.entries()) {
    if (entry.expiresAt <= now) {
      suggestCache.delete(key);
    }
  }
  while (suggestCache.size >= MAX_SUGGEST_CACHE_ENTRIES) {
    const oldestKey = suggestCache.keys().next().value;
    if (oldestKey === undefined) break;
    suggestCache.delete(oldestKey);
  }
}

function bucketCashStackForCache(cashStack: number): number {
  if (cashStack < 100_000) return Math.floor(cashStack / 10_000) * 10_000;
  if (cashStack < 10_000_000) return Math.floor(cashStack / 100_000) * 100_000;
  return Math.floor(cashStack / 1_000_000) * 1_000_000;
}

/**
 * Tight 3.5s per-fetch Wiki timeseries helper so candidate enrichment never eats
 * into the Gemini serverless budget.
 */
async function fetchItemTimeseriesFast(
  itemId: number,
  timestep: TimeseriesTimestep
): Promise<TimeseriesPoint[]> {
  const res = await fetch(`${WIKI_API_BASE}/timeseries?timestep=${timestep}&id=${itemId}`, {
    headers: {
      'User-Agent': WIKI_USER_AGENT,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(FAST_TIMESERIES_TIMEOUT_MS),
    next: { revalidate: timestep === '5m' ? 60 : 300 },
  });
  if (!res.ok) return [];
  const json = (await res.json()) as { data?: TimeseriesPoint[] };
  return Array.isArray(json.data) ? json.data : [];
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
  const reqRate = checkApiRateLimit('ai-suggest-req', clientIp, {
    limit: IP_REQUEST_LIMIT,
    windowMs: IP_REQUEST_WINDOW_MS,
  });
  if (!reqRate.allowed) {
    return NextResponse.json(
      {
        error: 'RATE_LIMITED',
        message: 'Too many AI suggestion requests. Please wait before trying again.',
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(reqRate.retryAfterSeconds),
          'Cache-Control': 'private, no-store',
        },
      }
    );
  }

  if (!hasAnyAiProvider()) {
    return NextResponse.json(
      {
        error: 'AI_PROVIDER_NOT_CONFIGURED',
        message: 'Set GEMINI_API_KEY and/or KILO_API_KEY on the server.',
      },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  let body: Partial<AiSuggestRequest>;
  try {
    const raw: unknown = await req.json();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
    }
    body = raw as Partial<AiSuggestRequest>;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const cashStack = body.cashStack;
  if (
    typeof cashStack !== 'number' ||
    !Number.isSafeInteger(cashStack) ||
    cashStack < 1_000
  ) {
    return NextResponse.json(
      { error: 'cashStack must be a safe integer >= 1,000 GP' },
      { status: 400 }
    );
  }

  const timeframe = body.timeframe ?? '4h';
  const riskProfile = body.riskProfile ?? 'balanced';
  const members = body.members ?? 'all';
  const forceRefresh = Boolean(body.forceRefresh);

  if (!VALID_TIMEFRAMES.has(timeframe)) {
    return NextResponse.json({ error: 'Invalid timeframe' }, { status: 400 });
  }
  if (!VALID_RISKS.has(riskProfile)) {
    return NextResponse.json({ error: 'Invalid riskProfile' }, { status: 400 });
  }
  if (!VALID_MEMBERS.has(members)) {
    return NextResponse.json({ error: 'Invalid members filter' }, { status: 400 });
  }

  const configuredModel = getDefaultGeminiModel();
  const providerSettings = await loadAiProviderSettings(getSupabaseAdmin());
  const cacheBucket = bucketCashStackForCache(cashStack);
  const cacheKey = `${providerSettings.preferredProvider}|${configuredModel}|${cacheBucket}|${timeframe}|${riskProfile}|${members}`;
  const now = Date.now();

  if (!forceRefresh) {
    const hit = suggestCache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      return NextResponse.json(
        {
          ...hit.payload,
          cached: true,
          telemetry: hit.payload.telemetry
            ? { ...hit.payload.telemetry, cacheStatus: 'HIT' }
            : undefined,
        },
        { headers: { 'Cache-Control': 'private, no-store' } }
      );
    }
  }

  // Enforce strict uncached Gemini spend rate limits so forceRefresh or cashStack jitter cannot drain quota
  const ipSpendRate = checkApiRateLimit('ai-suggest-spend-ip', clientIp, {
    limit: IP_GEMINI_CALL_LIMIT,
    windowMs: IP_GEMINI_CALL_WINDOW_MS,
  });
  if (!ipSpendRate.allowed) {
    return NextResponse.json(
      {
        error: 'RATE_LIMITED',
        message: 'Gemini refresh limit reached. Please wait a few minutes before regenerating.',
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(ipSpendRate.retryAfterSeconds),
          'Cache-Control': 'private, no-store',
        },
      }
    );
  }

  const globalSpendRate = checkApiRateLimit('ai-suggest-spend-global', 'global', {
    limit: GLOBAL_GEMINI_CALL_LIMIT,
    windowMs: GLOBAL_GEMINI_CALL_WINDOW_MS,
  });
  if (!globalSpendRate.allowed) {
    return NextResponse.json(
      {
        error: 'RATE_LIMITED',
        message: 'Hourly Gemini quota ceiling reached. Try again shortly.',
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(globalSpendRate.retryAfterSeconds),
          'Cache-Control': 'private, no-store',
        },
      }
    );
  }

  try {
    const snapshot = await fetchMarketSnapshot();
    const candidates = selectAiCandidates(snapshot.items, {
      cashStack,
      timeframe,
      riskProfile,
      members,
    }).slice(0, MAX_PROMPT_CANDIDATES);

    if (candidates.length === 0) {
      return NextResponse.json(
        {
          error: 'NO_CANDIDATES',
          message: 'No positive-margin items match your current cash stack and filters.',
        },
        { status: 400 }
      );
    }

    // Fast candidate enrichment: cap to top 10 items with 3.5s per-fetch timeout
    const enriched = await enrichMarketCandidates(
      candidates,
      {
        cashStack,
        refresh: forceRefresh,
        maxWikiEnrichItems: MAX_ENRICH_ITEMS,
      },
      {
        fetchItemTimeseries: fetchItemTimeseriesFast,
      }
    );

    const enrichedById = new Map(enriched.suggestions.map((s) => [s.item.id, s]));
    const candidateMap = new Map(candidates.map((c) => [c.id, c]));

    const promptInput = buildGeminiFlipPrompt(
      candidates,
      {
        cashStack,
        timeframe,
        riskProfile,
        members,
      },
      {
        byItemId: enrichedById,
        telemetry: enriched.telemetry,
        personalSummary: enriched.personalSummary,
      }
    );

    const aiRes = await runAiProvider(
      { systemInstruction: AI_SYSTEM_INSTRUCTION, input: promptInput },
      {
        preferredProvider: providerSettings.preferredProvider,
        kiloMode: 'flip_scan',
        responseJsonSchema: AI_SUGGESTION_JSON_SCHEMA,
        maxOutputTokens: 2048,
        timeoutMs: GEMINI_TIMEOUT_MS,
      }
    );

    const parsed = JSON.parse(
      stripMarkdownJsonFences(aiRes.text)
    ) as RawGeminiSuggestPayload;
    const verified = verifyAiSuggestions(
      Array.isArray(parsed.suggestions) ? parsed.suggestions : [],
      candidateMap,
      { cashStack, timeframe }
    );

    if (verified.length === 0) {
      throw new Error('No valid flip suggestions passed local tax/limit verification');
    }

    const payload: AiSuggestResponseWithTelemetry = {
      generatedAt: new Date().toISOString(),
      model: aiRes.model,
      provider: aiRes.provider,
      cached: false,
      marketPulse:
        typeof parsed.marketPulse === 'string' && parsed.marketPulse.trim()
          ? parsed.marketPulse.trim()
          : 'Live market candidates filtered by 2% tax-adjusted margin, multi-timeframe signals, and liquidity.',
      suggestions: verified,
      telemetry: enriched.telemetry,
    };

    pruneSuggestCache(now);
    suggestCache.set(cacheKey, {
      expiresAt: now + CACHE_TTL_MS,
      payload,
    });

    return NextResponse.json(payload, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'AI request failed';
    console.error('POST /api/ai/suggest failed:', rawMsg);
    const timedOut = rawMsg.includes('timed out') || rawMsg.includes('TimeoutError');
    return NextResponse.json(
      {
        error: timedOut ? 'AI_SUGGEST_TIMEOUT' : 'AI_SUGGEST_FAILED',
        message: timedOut
          ? 'Flip advisor timed out. Please try again.'
          : 'Could not generate flip suggestions. Check AI API keys/quota and try again.',
      },
      { status: timedOut ? 504 : 502, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
