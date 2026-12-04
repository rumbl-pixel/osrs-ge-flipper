/**
 * Kilo AI Gateway client — tiered, cost-optimized model router.
 *
 * Design constraints (do not violate):
 *  - ZERO LLM math. This module only routes and transports text. It never
 *    computes prices, tax, margins, ROI, bands, or quantities, and never
 *    mutates deterministic numbers produced by the TypeScript engine.
 *  - Auth via `process.env.KILO_API_KEY` only.
 *  - OpenAI-compatible Chat Completions shape over the Kilo Gateway base URL.
 *    Uses `fetch` so no extra SDK dependency is required.
 */

export type StrategistMode =
  | 'flip_scan'
  | 'slot_triage'
  | 'catalyst_audit'
  | 'flipbot_chat'
  | 'flipbot_light';

export interface StrategistModelConfig {
  /** Primary (cheapest accurate) model for the task type. */
  defaultModel: string;
  /** Fallback model used on 429/5xx/network failure. */
  fallbackModel: string;
  /** Hard output token budget. */
  maxTokens: number;
  /** Low temperature for determinism. */
  temperature: number;
}

export const DEFAULT_GATEWAY_BASE_URL = 'https://api.kilo.ai/api/gateway';

// NOTE: model IDs are exact as listed on https://api.kilo.ai/api/gateway/models.
// The "-latest" aliases are exposed by the gateway with a leading `~`.
export const STRATEGIST_MODEL_CONFIG: Readonly<Record<StrategistMode, StrategistModelConfig>> = {
  flip_scan: {
    defaultModel: '~anthropic/claude-haiku-latest',
    fallbackModel: '~deepseek/deepseek-v4-flash-latest',
    maxTokens: 800,
    temperature: 0.15,
  },
  slot_triage: {
    defaultModel: '~anthropic/claude-haiku-latest',
    fallbackModel: '~deepseek/deepseek-v4-flash-latest',
    maxTokens: 800,
    temperature: 0.1,
  },
  catalyst_audit: {
    defaultModel: '~deepseek/deepseek-pro-latest',
    fallbackModel: 'google/gemini-2.5-flash',
    maxTokens: 1200,
    temperature: 0.2,
  },
  // Flipbot deep analysis (picks, risk, ledger review): most capable model.
  flipbot_chat: {
    defaultModel: 'anthropic/claude-opus-5',
    fallbackModel: '~anthropic/claude-sonnet-latest',
    maxTokens: 1600,
    temperature: 0.3,
  },
  // Flipbot small talk / quick lookups: near-free model.
  flipbot_light: {
    defaultModel: 'kilo-auto/free',
    fallbackModel: '~anthropic/claude-haiku-latest',
    maxTokens: 300,
    temperature: 0.5,
  },
};

/** Env-var overrides keyed by task type: `KILO_MODEL_FLIP_SCAN`, etc. */
const MODE_ENV_KEYS: Readonly<Record<StrategistMode, keyof typeof process.env>> = {
  flip_scan: 'KILO_MODEL_FLIP_SCAN',
  slot_triage: 'KILO_MODEL_SLOT_TRIAGE',
  catalyst_audit: 'KILO_MODEL_CATALYST_AUDIT',
  flipbot_chat: 'KILO_MODEL_FLIPBOT',
  flipbot_light: 'KILO_MODEL_FLIPBOT_LIGHT',
};

/**
 * Resolves the configured model for a task type. Env-var override wins;
 * otherwise the tiered default is used.
 */
export function resolveModelForMode(mode: StrategistMode, env: NodeJS.ProcessEnv = process.env): StrategistModelConfig {
  const config = STRATEGIST_MODEL_CONFIG[mode];
  const overrideKey = MODE_ENV_KEYS[mode];
  const override = env[overrideKey]?.trim();
  if (!override) {
    return { ...config, defaultModel: config.defaultModel };
  }
  return {
    ...config,
    defaultModel: override,
    // If the operator overrides the primary, still keep the built-in fallback,
    // but never let fallback equal primary (would retry the same failing model).
    fallbackModel: config.fallbackModel === override ? '' : config.fallbackModel,
  };
}

export interface KiloGatewayOptions {
  apiKey?: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

export interface KiloMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface KiloCompletionRequest extends KiloGatewayOptions {
  mode: StrategistMode;
  messages: KiloMessage[];
  /** Optional output text budget override; clamped to the mode's hard budget. */
  maxTokens?: number;
  temperature?: number;
}

export interface KiloUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  /** Real USD cost reported by the gateway (`usage.cost`), when present. */
  costUsd: number | null;
}

export interface KiloCompletionResult {
  text: string;
  model: string;
  usedFallback: boolean;
  attempts: number;
  latencyMs: number;
  usage: KiloUsage | null;
  /** Estimated USD cost for the winning attempt, when the gateway reports usage. */
  estimatedCostUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  responseId: string | null;
}

interface ChatCompletionResponse {
  id?: string;
  choices?: Array<{
    message?: { role?: string; content?: string | null };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    /** Gateway-reported real cost in USD. */
    cost?: number;
  };
}

// 404 included deliberately: an unknown/retired model id is exactly when the
// fallback should rescue the request (learned from a real gateway 404 on a
// stale model alias).
const RETRYABLE_STATUS = new Set([404, 429, 500, 502, 503, 504]);

function isRetryableStatus(status: number): boolean {
  return RETRYABLE_STATUS.has(status);
}

function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError || (err instanceof Error && /fetch|network|ECONN|timeout/i.test(err.message));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractText(payload: ChatCompletionResponse): string {
  if (!payload.choices || payload.choices.length === 0) {
    throw new Error('Kilo Gateway returned no choices');
  }
  const content = payload.choices[0]?.message?.content;
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new Error('Kilo Gateway returned an empty completion');
  }
  return content.trim();
}

/**
 * Calls the Kilo Gateway with the given model and returns a normalized result plus
 * raw usage. Throws on non-2xx so the caller can decide whether to fall back.
 */
async function callOnce(
  baseUrl: string,
  apiKey: string,
  model: string,
  messages: KiloMessage[],
  opts: {
    maxTokens: number;
    temperature: number;
    timeoutMs: number;
    fetchFn: typeof fetch;
  }
): Promise<{ text: string; usage: KiloUsage | null; responseId: string | null }> {
  const url = `${baseUrl.replace(/\/$/, '')}/chat/completions`;
  const res = await opts.fetchFn(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      max_tokens: opts.maxTokens,
      temperature: opts.temperature,
      stream: false,
    }),
    signal: AbortSignal.timeout(opts.timeoutMs),
  });

  if (!res.ok) {
    let detail = '';
    try {
      const body = (await res.json()) as { error?: { message?: string } | string };
      const err = typeof body === 'object' && body !== null ? (body.error as { message?: string } | undefined) : undefined;
      detail = typeof err === 'string' ? err : (err?.message ?? '');
    } catch {
      detail = '';
    }
    const err = new Error(
      `Kilo Gateway ${res.status}${detail ? `: ${detail}` : ''}`
    ) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  const payload = (await res.json()) as ChatCompletionResponse;
  const usage: KiloUsage | null = payload.usage
    ? {
        promptTokens: payload.usage.prompt_tokens ?? null,
        completionTokens: payload.usage.completion_tokens ?? null,
        totalTokens: payload.usage.total_tokens ?? null,
        costUsd: typeof payload.usage.cost === 'number' ? payload.usage.cost : null,
      }
    : null;

  return {
    text: extractText(payload),
    usage,
    responseId: payload.id ?? null,
  };
}

/**
 * Fallback model pricing (USD per 1M tokens) used only when the gateway omits
 * `usage.cost`. Values reflect the gateway catalog at time of wiring (per-token
 * prices × 1e6). Not used for any trading math.
 */
const MODEL_PRICE_PER_1M_TOKENS: Readonly<Record<string, { input: number; output: number }>> = {
  '~anthropic/claude-haiku-latest': { input: 0.1, output: 0.5 },
  '~anthropic/claude-sonnet-latest': { input: 2.0, output: 10.0 },
  '~deepseek/deepseek-v4-flash-latest': { input: 0.0458, output: 0.27 },
  '~deepseek/deepseek-pro-latest': { input: 0.2787, output: 4.4 },
  'google/gemini-2.5-flash': { input: 0.3, output: 2.5 },
};

function estimateCostUsd(model: string, usage: KiloUsage | null): number | null {
  if (!usage) return null;
  // Prefer the gateway's own reported cost when available.
  if (usage.costUsd !== null && Number.isFinite(usage.costUsd)) {
    return usage.costUsd;
  }
  if (usage.promptTokens === null || usage.completionTokens === null) {
    return null;
  }
  const price = MODEL_PRICE_PER_1M_TOKENS[model];
  if (!price) return null;
  return (usage.promptTokens / 1_000_000) * price.input +
    (usage.completionTokens / 1_000_000) * price.output;
}

function modelDisplayName(model: string): string {
  return model.split('/').pop() ?? model;
}

/**
 * Runs a strategist completion with tiered fallback: primary model first, then the
 * configured fallback on any 429/5xx/network error. Logs token + cost telemetry to
 * stderr. Performs NO math and mutates NO input numbers.
 */
export async function callKiloStrategist(req: KiloCompletionRequest): Promise<KiloCompletionResult> {
  const env = req.env ?? process.env;
  const apiKey = (req.apiKey ?? env.KILO_API_KEY?.trim() ?? '').trim();
  if (!apiKey) {
    throw new Error('KILO_API_KEY is not configured');
  }

  const baseUrl = (req.baseUrl ?? env.KILO_GATEWAY_BASE_URL?.trim() ?? DEFAULT_GATEWAY_BASE_URL).trim();
  const timeoutMs = Math.max(5_000, req.timeoutMs ?? 45_000);
  const fetchFn = req.fetchFn ?? fetch;

  const config = resolveModelForMode(req.mode, env);
  const maxTokens = Math.max(32, Math.min(config.maxTokens, req.maxTokens ?? config.maxTokens));
  const temperature = req.temperature ?? config.temperature;

  const models =
    config.fallbackModel && config.fallbackModel !== config.defaultModel
      ? [config.defaultModel, config.fallbackModel]
      : [config.defaultModel];

  let lastErr: unknown = null;
  const startedAt = Date.now();

  for (let i = 0; i < models.length; i += 1) {
    const model = models[i];
    try {
      const { text, usage, responseId } = await callOnce(baseUrl, apiKey, model, req.messages, {
        maxTokens,
        temperature,
        timeoutMs,
        fetchFn,
      });
      const latencyMs = Date.now() - startedAt;
      const cost = estimateCostUsd(model, usage);

      console.info(
        `[kilo-router] mode=${req.mode} model=${modelDisplayName(model)} attempts=${i + 1} ` +
        `tokens=${usage?.totalTokens ?? 'n/a'} cost_usd=${cost === null ? 'n/a' : cost.toFixed(6)} ` +
        `latency_ms=${latencyMs}`
      );

      return {
        text,
        model,
        usedFallback: i > 0,
        attempts: i + 1,
        latencyMs,
        usage,
        estimatedCostUsd: cost,
        inputTokens: usage?.promptTokens ?? null,
        outputTokens: usage?.completionTokens ?? null,
        responseId,
      };
    } catch (err) {
      lastErr = err;
      const status = (err as { status?: number }).status;
      const retryable = status === undefined ? isNetworkError(err) : isRetryableStatus(status);
      console.warn(
        `[kilo-router] mode=${req.mode} model=${modelDisplayName(model)} failed` +
        `${status ? ` status=${status}` : ''} retryable=${retryable}`
      );
      if (!retryable || i === models.length - 1) {
        throw err;
      }
      // Short backoff before the fallback model.
      await sleep(400);
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Kilo Gateway request failed');
}
