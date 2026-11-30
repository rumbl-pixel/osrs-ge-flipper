import { GoogleGenAI } from '@google/genai';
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
import { enrichMarketCandidates } from '@/lib/suggestion-learning';
import type {
  AiSuggestRequest,
  FlipTimeframe,
  MembersFilter,
  RiskProfile,
} from '@/lib/types';
import { fetchMarketSnapshot } from '@/lib/wiki-api';

export const runtime = 'nodejs';

const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_SUGGEST_CACHE_ENTRIES = 64;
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

function getDefaultModel(): string {
  const configured = process.env.GEMINI_MODEL?.trim();
  if (configured) return configured;
  return 'gemini-3.8-flash';
}

export async function POST(req: NextRequest) {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json(
      {
        error: 'GEMINI_API_KEY_MISSING',
        message: 'Add GEMINI_API_KEY to .env.local and restart the dev server.',
      },
      { status: 503 }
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

  const model = getDefaultModel();
  const cacheKey = `${model}|${cashStack}|${timeframe}|${riskProfile}|${members}`;
  const now = Date.now();

  if (!forceRefresh) {
    const hit = suggestCache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      return NextResponse.json({
        ...hit.payload,
        cached: true,
        telemetry: hit.payload.telemetry
          ? { ...hit.payload.telemetry, cacheStatus: 'HIT' }
          : undefined,
      });
    }
  }

  try {
    const snapshot = await fetchMarketSnapshot();
    const candidates = selectAiCandidates(snapshot.items, {
      cashStack,
      timeframe,
      riskProfile,
      members,
    });

    if (candidates.length === 0) {
      return NextResponse.json(
        {
          error: 'NO_CANDIDATES',
          message: 'No positive-margin items match your current cash stack and filters.',
        },
        { status: 400 }
      );
    }

    // Enrich top candidates with multi-timeframe Wiki 1h/6h timeseries, Supabase personal
    // flip win-rate history, and historical price snapshots before querying Gemini.
    const enriched = await enrichMarketCandidates(candidates, {
      cashStack,
      refresh: forceRefresh,
      maxWikiEnrichItems: 18,
    });

    const enrichedById = new Map(enriched.suggestions.map((s) => [s.item.id, s]));
    const candidateMap = new Map(candidates.map((c) => [c.id, c]));
    const client = new GoogleGenAI({ apiKey });

    const interaction = await client.interactions.create({
      model,
      system_instruction: AI_SYSTEM_INSTRUCTION,
      input: buildGeminiFlipPrompt(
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
      ),
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: AI_SUGGESTION_JSON_SCHEMA,
      },
    });

    if (!interaction.output_text) {
      throw new Error('Gemini returned an empty response');
    }

    const parsed = JSON.parse(interaction.output_text) as RawGeminiSuggestPayload;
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
      model,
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

    return NextResponse.json(payload);
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Gemini request failed';
    console.error('POST /api/ai/suggest failed:', rawMsg);
    return NextResponse.json(
      {
        error: 'AI_SUGGEST_FAILED',
        message: 'Could not generate Gemini flip suggestions. Check API key/quota and try again.',
      },
      { status: 502 }
    );
  }
}
