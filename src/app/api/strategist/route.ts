import { NextRequest, NextResponse } from 'next/server';
import { stripMarkdownJsonFences } from '@/lib/ai-chat';
import type { StrategistMode } from '@/lib/ai/kiloRouter';
import {
  hasAnyAiProvider,
  loadAiProviderSettings,
  runAiProvider,
} from '@/lib/ai/aiProviders';
import { getSupabaseAdmin } from '@/lib/supabase-fifo';
import {
  buildStrategistUserPrompt,
  type CatalystAuditEntry,
  type FlipScanEntry,
  type SlotTriageEntry,
  type StrategistAccountProfile,
  type StrategistActiveSlot,
  type StrategistCandidate,
  type StrategistNewsContext,
} from '@/lib/ai/strategistPrompts';
import {
  checkApiRateLimit,
  enforceSensitiveRouteAuth,
  getClientIp,
} from '@/lib/auth';

export const runtime = 'nodejs';
export const maxDuration = 60;

const VALID_MODES: ReadonlySet<StrategistMode> = new Set<StrategistMode>([
  'flip_scan',
  'slot_triage',
  'catalyst_audit',
]);

const IP_REQUEST_LIMIT = 12;
const IP_REQUEST_WINDOW_MS = 15 * 60 * 1000;

/** Output token budget per mode; mirrors STRATEGIST_MODEL_CONFIG in kiloRouter. */
const STRATEGIST_MODE_TOKEN_BUDGET: Readonly<Record<StrategistMode, number>> = {
  flip_scan: 800,
  slot_triage: 800,
  catalyst_audit: 1200,
  flipbot_chat: 1600,
  flipbot_light: 300,
};

interface StrategistRequest {
  mode: StrategistMode;
  candidates: StrategistCandidate[];
  activeSlots: StrategistActiveSlot[];
  accounts: StrategistAccountProfile[];
  newsContext?: StrategistNewsContext | null;
}

function readMode(raw: unknown): { mode?: StrategistMode; error?: string } {
  if (typeof raw !== 'string' || !VALID_MODES.has(raw as StrategistMode)) {
    return { error: `mode must be one of: ${[...VALID_MODES].join(', ')}` };
  }
  return { mode: raw as StrategistMode };
}

function assertObjectArray(raw: unknown, label: string): unknown[] {
  if (!Array.isArray(raw)) {
    throw new Error(`${label} must be an array`);
  }
  return raw;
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
  const reqRate = checkApiRateLimit('strategist-req', clientIp, {
    limit: IP_REQUEST_LIMIT,
    windowMs: IP_REQUEST_WINDOW_MS,
  });
  if (!reqRate.allowed) {
    return NextResponse.json(
      { error: 'RATE_LIMITED', message: 'Too many strategist requests. Please wait shortly.' },
      { status: 429, headers: { 'Retry-After': String(reqRate.retryAfterSeconds), 'Cache-Control': 'private, no-store' } }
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

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
  }

  const parsed = body as Record<string, unknown>;
  const modeRes = readMode(parsed.mode);
  if (modeRes.error) {
    return NextResponse.json({ error: modeRes.error }, { status: 400 });
  }
  const mode = modeRes.mode as StrategistMode;

  let candidates: StrategistCandidate[] = [];
  let activeSlots: StrategistActiveSlot[] = [];
  let accounts: StrategistAccountProfile[] = [];
  try {
    candidates = assertObjectArray(parsed.candidates, 'candidates') as StrategistCandidate[];
    activeSlots = assertObjectArray(parsed.activeSlots, 'activeSlots') as StrategistActiveSlot[];
    accounts = assertObjectArray(parsed.accounts, 'accounts') as StrategistAccountProfile[];
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Invalid payload' },
      { status: 400 }
    );
  }

  if (mode === 'catalyst_audit' && !parsed.newsContext) {
    return NextResponse.json(
      { error: 'newsContext is required for catalyst_audit mode' },
      { status: 400 }
    );
  }

  // Cap candidate/slot fan-out so prompt size and cost stay bounded.
  candidates = candidates.slice(0, 20);
  activeSlots = activeSlots.slice(0, 12);
  const newsContext = (parsed.newsContext as StrategistNewsContext | null | undefined) ?? null;

  if (mode === 'flip_scan' && candidates.length === 0) {
    return NextResponse.json({ error: 'candidates must be non-empty for flip_scan' }, { status: 400 });
  }

  const messages = buildStrategistUserPrompt({
    mode,
    candidates,
    activeSlots,
    accounts,
    newsContext,
  });

  try {
    const providerSettings = await loadAiProviderSettings(getSupabaseAdmin());
    const systemMessage = messages.find((m) => m.role === 'system')?.content ?? '';
    const userMessage = messages
      .filter((m) => m.role !== 'system')
      .map((m) => m.content)
      .join('\n\n');
    const result = await runAiProvider(
      { systemInstruction: systemMessage, input: userMessage },
      {
        preferredProvider: providerSettings.preferredProvider,
        kiloMode: mode,
        kiloMessages: messages,
        responseJsonSchema: { type: 'object' },
        maxOutputTokens: STRATEGIST_MODE_TOKEN_BUDGET[mode],
        timeoutMs: 45_000,
      }
    );

    const trimmed = stripMarkdownJsonFences(result.text);
    let modelPayload: Record<string, unknown>;
    try {
      const parsedJson: unknown = JSON.parse(trimmed);
      if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
        throw new Error('strategist output is not a JSON object');
      }
      modelPayload = parsedJson as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: 'STRATEGIST_INVALID_JSON', message: 'Strategist returned non-JSON output.' },
        { status: 502, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    // Re-attach authority: build ID -> deterministic candidate/slot maps and strip
    // any numbers the model might have invented. The model's role is reference only.
    const verdict = buildVerdictPayload(mode, modelPayload, candidates, activeSlots, newsContext);

    return NextResponse.json(
      {
        generatedAt: new Date().toISOString(),
        mode,
        model: result.model,
        provider: result.provider,
        usedFallback: result.usedFallback,
        ...verdict,
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'strategist request failed';
    console.error('POST /api/strategist failed:', rawMsg);
    const notConfigured = rawMsg.includes('No AI provider is configured');
    return NextResponse.json(
      {
        error: notConfigured ? 'AI_PROVIDER_NOT_CONFIGURED' : 'STRATEGIST_FAILED',
        message: notConfigured
          ? 'Set GEMINI_API_KEY and/or KILO_API_KEY on the server.'
          : 'Could not generate a strategist verdict. Check API key/quota and try again.',
      },
      { status: notConfigured ? 503 : 502, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}

/**
 * Normalizes model output into a safe verdict where every numeric field is pulled
 * from the deterministic candidate/slot source (zero model math). The model only
 * contributes IDs, enums, and prose.
 */
function buildVerdictPayload(
  mode: StrategistMode,
  modelPayload: Record<string, unknown>,
  candidates: readonly StrategistCandidate[],
  activeSlots: readonly StrategistActiveSlot[],
  newsContext: StrategistNewsContext | null
): Record<string, unknown> {
  const candidateById = new Map(candidates.map((c) => [c.itemId, c]));
  const slotById = new Map(activeSlots.map((s) => [s.slotId, s]));

  const verdict = typeof modelPayload.verdict === 'string' ? modelPayload.verdict : '';

  if (mode === 'flip_scan') {
    const rawPicks = Array.isArray(modelPayload.picks) ? modelPayload.picks : [];
    const picks: FlipScanEntry[] = [];
    for (const raw of rawPicks) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Record<string, unknown>;
      const itemId = r.itemId as number;
      const candidate = candidateById.get(itemId);
      if (!candidate) continue;
      const account = (r.account as 'main' | 'alt') === 'main' ? 'main' : 'alt';
      picks.push({
        itemId: candidate.itemId,
        account,
        slotAllocation: typeof r.slotAllocation === 'string' ? r.slotAllocation : `market (${candidate.name})`,
        rationale: jsonString(r.rationale) ?? `ROI ${candidate.roiPct.toFixed(2)}% after tax, spread ${candidate.spread} gp.`,
        riskNote: jsonString(r.riskNote) ?? 'Watch live 5m spread for undercutting.',
      });
    }
    return {
      verdict,
      stayLiquidReason: jsonString(modelPayload.stayLiquidReason) ?? null,
      picks,
    };
  }

  if (mode === 'slot_triage') {
    const rawTriages = Array.isArray(modelPayload.triages) ? modelPayload.triages : [];
    const triages: SlotTriageEntry[] = [];
    for (const raw of rawTriages) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Record<string, unknown>;
      const slotId = r.slotId as string;
      const slot = slotById.get(slotId);
      if (!slot) continue;
      const verdictVal = r.verdict === 'REPRICE' || r.verdict === 'CUT' ? r.verdict : 'HOLD';
      triages.push({
        slotId: slot.slotId,
        verdict: verdictVal,
        rationale: jsonString(r.rationale) ?? verdictVal,
      });
    }
    // Ensure every active slot gets a verdict even if the model omitted some.
    const covered = new Set(triages.map((t) => t.slotId));
    for (const slot of activeSlots) {
      if (!covered.has(slot.slotId)) {
        triages.push({ slotId: slot.slotId, verdict: 'HOLD', rationale: 'No signal — defaulting to HOLD.' });
      }
    }
    return { verdict, triages };
  }

  // catalyst_audit
  const rawImpacts = Array.isArray(modelPayload.impacts) ? modelPayload.impacts : [];
  const impacts: CatalystAuditEntry[] = [];
  for (const raw of rawImpacts) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const impact =
      r.impact === 'BULLISH' || r.impact === 'BEARISH' || r.impact === 'NEUTRAL' || r.impact === 'STAY_LIQUID'
        ? r.impact
        : 'NEUTRAL';
    impacts.push({
      catalystTitle: jsonString(r.catalystTitle) ?? newsContext?.title ?? 'Catalyst',
      impact,
      affectedCategories: Array.isArray(r.affectedCategories)
        ? r.affectedCategories.filter((x): x is string => typeof x === 'string')
        : [],
      recommendedAction: jsonString(r.recommendedAction) ?? impact,
      rationale: jsonString(r.rationale) ?? impact,
    });
  }
  return { verdict, impacts };
}

function jsonString(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}
