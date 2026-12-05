/**
 * AI provider preference + automatic failover between Google Gemini and the
 * Kilo Gateway.
 *
 * Design constraints (do not violate):
 *  - ZERO LLM math. This module only decides WHICH provider answers and passes
 *    plain text through. Prices, tax, margins, ROI, bands and quantities always
 *    come from the deterministic TypeScript engine.
 *  - Provider preference is the single source of truth in this module and is
 *    persisted in `app_settings` under `AI_PROVIDER_SETTINGS_KEY`. A provider
 *    whose API key is missing is skipped, so a deployment that only sets one key
 *    behaves exactly as before.
 *  - Fallback is a circuit breaker: after a provider fails, it is skipped for
 *    `PROVIDER_COOLOFF_MS` so a dead key does not add latency to every request.
 *
 * Tests inject `fetchFn` and a `now()` clock so cooldown state is deterministic.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { callGeminiFast, getDefaultGeminiModel } from '../ai-chat.ts';
import { callKiloStrategist, type StrategistMode } from './kiloRouter.ts';

export const AI_PROVIDER_SETTINGS_KEY = 'ai_provider_settings';
export const PROVIDER_COOLOFF_MS = 60_000;

export type AiProviderId = 'gemini' | 'kilo';

export const AI_PROVIDER_ORDER: readonly AiProviderId[] = ['gemini', 'kilo'];

export const DEFAULT_AI_PROVIDER: AiProviderId = 'gemini';

export const AI_PROVIDER_LABELS: Readonly<Record<AiProviderId, string>> = {
  gemini: 'Google Gemini',
  kilo: 'Kilo Gateway',
};

export interface AiProviderSettings {
  preferredProvider: AiProviderId;
  updatedAt: string | null;
}

export const DEFAULT_AI_PROVIDER_SETTINGS: AiProviderSettings = {
  preferredProvider: DEFAULT_AI_PROVIDER,
  updatedAt: null,
};

export function isAiProviderId(raw: unknown): raw is AiProviderId {
  return raw === 'gemini' || raw === 'kilo';
}

export function normalizeAiProviderSettings(raw: unknown): AiProviderSettings {
  const rec =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  return {
    preferredProvider: isAiProviderId(rec.preferredProvider)
      ? rec.preferredProvider
      : DEFAULT_AI_PROVIDER,
    updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : null,
  };
}

export async function loadAiProviderSettings(
  supabase: SupabaseClient | null
): Promise<AiProviderSettings> {
  if (!supabase) return { ...DEFAULT_AI_PROVIDER_SETTINGS };
  try {
    const { data, error } = await supabase
      .from('app_settings')
      .select('value, updated_at')
      .eq('key', AI_PROVIDER_SETTINGS_KEY)
      .maybeSingle();
    if (error || !data || typeof data.value !== 'object' || data.value === null) {
      return { ...DEFAULT_AI_PROVIDER_SETTINGS };
    }
    const normalized = normalizeAiProviderSettings(data.value);
    return {
      ...normalized,
      updatedAt:
        typeof data.updated_at === 'string' ? data.updated_at : normalized.updatedAt,
    };
  } catch {
    return { ...DEFAULT_AI_PROVIDER_SETTINGS };
  }
}

export async function saveAiProviderSettings(
  supabase: SupabaseClient,
  preferredProvider: AiProviderId
): Promise<AiProviderSettings> {
  const normalized: AiProviderSettings = {
    preferredProvider,
    updatedAt: new Date().toISOString(),
  };
  const { error } = await supabase.from('app_settings').upsert(
    {
      key: AI_PROVIDER_SETTINGS_KEY,
      value: { preferredProvider: normalized.preferredProvider },
      updated_at: normalized.updatedAt,
    },
    { onConflict: 'key' }
  );
  if (error) {
    throw new Error(`Failed to save AI provider settings: ${error.message}`);
  }
  return normalized;
}

// ---------------------------------------------------------------------------
// Circuit breaker (in-memory, per server instance)
// ---------------------------------------------------------------------------

interface BreakerState {
  failedAt: number;
  message: string;
}

const breaker = new Map<AiProviderId, BreakerState>();

/** Test/reset hook so cooldown state never leaks between tests. */
export function resetProviderBreakers(): void {
  breaker.clear();
}

export function isProviderCoolingDown(id: AiProviderId, now: number): boolean {
  const state = breaker.get(id);
  if (!state) return false;
  if (now - state.failedAt >= PROVIDER_COOLOFF_MS) {
    breaker.delete(id);
    return false;
  }
  return true;
}

function markProviderFailed(id: AiProviderId, err: unknown, now: number): void {
  breaker.set(id, {
    failedAt: now,
    message: err instanceof Error ? err.message : 'unknown error',
  });
}

function markProviderHealthy(id: AiProviderId): void {
  breaker.delete(id);
}

// ---------------------------------------------------------------------------
// Provider availability
// ---------------------------------------------------------------------------

export interface AiProviderKeyStatus {
  configured: boolean;
  coolingDown: boolean;
  lastError: string | null;
}

export function readProviderKeys(env: NodeJS.ProcessEnv = process.env): Record<AiProviderId, string> {
  return {
    gemini: env.GEMINI_API_KEY?.trim() || '',
    kilo: env.KILO_API_KEY?.trim() || '',
  };
}

export function providerKeyStatus(
  env: NodeJS.ProcessEnv = process.env,
  now: number = Date.now()
): Record<AiProviderId, AiProviderKeyStatus> {
  const keys = readProviderKeys(env);
  const out = {} as Record<AiProviderId, AiProviderKeyStatus>;
  for (const id of AI_PROVIDER_ORDER) {
    const state = breaker.get(id);
    const cooling = isProviderCoolingDown(id, now);
    out[id] = {
      configured: Boolean(keys[id]),
      coolingDown: cooling,
      lastError: state ? state.message : null,
    };
  }
  return out;
}

/** True when at least one provider has an API key configured. */
export function hasAnyAiProvider(env: NodeJS.ProcessEnv = process.env): boolean {
  const keys = readProviderKeys(env);
  return Boolean(keys.gemini || keys.kilo);
}

/** True when at least one provider is both configured and not cooling down. */
export function hasUsableAiProvider(
  env: NodeJS.ProcessEnv = process.env,
  now: number = Date.now()
): boolean {
  const keys = readProviderKeys(env);
  return AI_PROVIDER_ORDER.some((id) => keys[id] && !isProviderCoolingDown(id, now));
}

// ---------------------------------------------------------------------------
// Request building + execution
// ---------------------------------------------------------------------------

export interface AiPromptParts {
  systemInstruction: string;
  input: string;
}

export interface AiProviderCallOptions {
  /** Empty array => plain-text answer; non-empty => JSON object matching the schema. */
  responseJsonSchema?: Record<string, unknown>;
  maxOutputTokens?: number;
  timeoutMs?: number;
  /** Kilo strategist mode selected when durable messages are used. */
  kiloMode?: StrategistMode;
  /** Pre-built Kilo chat messages (e.g. Flipbot history). Overrides systemInstruction/input. */
  kiloMessages?: { role: 'system' | 'user' | 'assistant'; content: string }[];
}

export interface AiProviderCallResult {
  text: string;
  provider: AiProviderId;
  model: string;
  /** True when the preferred provider failed and the other one answered. */
  usedFallback: boolean;
  attempts: number;
}

export interface RunAiProviderOptions extends AiProviderCallOptions {
  preferredProvider?: AiProviderId;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  now?: () => number;
  /** Test hook: swap the Gemini transport (defaults to the SDK helper). */
  geminiCallFn?: typeof callGeminiFast;
}

/**
 * Runs one prompt through the preferred provider, falling back to the other
 * provider on any failure. Only providers with an API key participate, and a
 * provider inside its cooldown window is skipped unless it is the only option.
 *
 * Throws the last provider error when every available provider fails.
 */
export async function runAiProvider(
  prompt: AiPromptParts,
  opts: RunAiProviderOptions = {}
): Promise<AiProviderCallResult> {
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now;
  const keys = readProviderKeys(env);

  const configured = AI_PROVIDER_ORDER.filter((id) => Boolean(keys[id]));
  if (configured.length === 0) {
    throw new Error('No AI provider is configured (set GEMINI_API_KEY and/or KILO_API_KEY)');
  }

  const preferred = isAiProviderId(opts.preferredProvider)
    ? opts.preferredProvider
    : DEFAULT_AI_PROVIDER;
  const ordered: AiProviderId[] = [
    ...(configured.includes(preferred) ? [preferred] : []),
    ...configured.filter((id) => id !== preferred),
  ];

  const ready = ordered.filter((id) => !isProviderCoolingDown(id, now()));
  const candidates = ready.length > 0 ? ready : ordered;

  let lastErr: unknown = null;
  let lastProvider: AiProviderId = preferred;
  const startedAt = now();

  for (let i = 0; i < candidates.length; i += 1) {
    const provider = candidates[i];
    lastProvider = provider;
    const timeoutMs = Math.max(2_000, (opts.timeoutMs ?? 45_000) - (now() - startedAt));
    try {
      const result = await callProvider(provider, keys[provider], prompt, opts, timeoutMs);
      markProviderHealthy(provider);
      return {
        text: result.text,
        provider,
        model: result.model,
        usedFallback: provider !== preferred,
        attempts: i + 1,
      };
    } catch (err) {
      lastErr = err;
      markProviderFailed(provider, err, now());
      console.warn(
        `[ai-provider] provider=${provider} failed:`,
        err instanceof Error ? err.message : 'unknown error'
      );
    }
  }

  const detail = lastErr instanceof Error ? lastErr.message : 'all AI providers failed';
  throw new Error(`${AI_PROVIDER_LABELS[lastProvider]} failed: ${detail}`);
}

async function callProvider(
  provider: AiProviderId,
  apiKey: string,
  prompt: AiPromptParts,
  opts: RunAiProviderOptions,
  timeoutMs: number
): Promise<{ text: string; model: string }> {
  if (provider === 'gemini') {
    const geminiCall = opts.geminiCallFn ?? callGeminiFast;
    const res = await geminiCall({
      apiKey,
      model: getDefaultGeminiModel(),
      systemInstruction: prompt.systemInstruction,
      input: prompt.input,
      responseJsonSchema: opts.responseJsonSchema,
      maxOutputTokens: opts.maxOutputTokens ?? 2048,
      timeoutMs,
    });
    return { text: res.text, model: res.modelUsed };
  }

  const mode = opts.kiloMode ?? 'flipbot_chat';
  // A JSON schema means the caller expects machine-parsable output, so steer the
  // model explicitly — the Kilo Gateway has no native response_format binding.
  const kiloPrompt = opts.responseJsonSchema
    ? { ...prompt, systemInstruction: `${prompt.systemInstruction}\n\nRespond with a single valid JSON object only — no markdown fences, no prose.` }
    : prompt;
  const res = await callKiloStrategist({
    mode,
    messages:
      opts.kiloMessages && opts.kiloMessages.length > 0
        ? opts.kiloMessages
        : [
            { role: 'system', content: kiloPrompt.systemInstruction },
            { role: 'user', content: kiloPrompt.input },
          ],
    apiKey,
    timeoutMs,
    fetchFn: opts.fetchFn,
    env: opts.env,
    maxTokens: opts.maxOutputTokens,
  });
  return { text: res.text, model: res.model };
}
