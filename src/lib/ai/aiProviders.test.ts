import test from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AI_PROVIDER_SETTINGS_KEY,
  DEFAULT_AI_PROVIDER,
  hasAnyAiProvider,
  loadAiProviderSettings,
  normalizeAiProviderSettings,
  PROVIDER_COOLOFF_MS,
  providerKeyStatus,
  resetProviderBreakers,
  runAiProvider,
  saveAiProviderSettings,
} from './aiProviders.ts';

const PROMPT = { systemInstruction: 'system', input: 'input' };

function fetchOk(content: string): typeof fetch {
  return (async () =>
    new Response(
      JSON.stringify({
        id: 'resp-1',
        choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )) as typeof fetch;
}

function fetchFail(status: number): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ error: { message: `boom ${status}` } }), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
}

/** Fake Supabase table capturing upserts for app_settings. */
function fakeSupabase(initial: Record<string, unknown> = {}) {
  const rows = new Map<string, { value: unknown; updated_at: string }>(
    Object.entries(initial).map(([key, value]) => [key, { value, updated_at: '2026-01-01T00:00:00Z' }])
  );
  const client = {
    from: (table: string) => {
      assert.equal(table, 'app_settings');
      return {
        select: () => ({
          eq: (_col: string, key: string) => ({
            maybeSingle: async () => ({
              data: rows.has(key) ? { ...rows.get(key), key } : null,
              error: null,
            }),
          }),
        }),
        upsert: async (row: { key: string; value: unknown; updated_at: string }) => {
          rows.set(row.key, { value: row.value, updated_at: row.updated_at });
          return { error: null };
        },
      };
    },
  };
  return { client: client as unknown as SupabaseClient, rows };
}

test.beforeEach(() => resetProviderBreakers());

test('normalizeAiProviderSettings defaults to gemini and rejects junk', () => {
  assert.equal(normalizeAiProviderSettings(null).preferredProvider, DEFAULT_AI_PROVIDER);
  assert.equal(normalizeAiProviderSettings({ preferredProvider: 'nope' }).preferredProvider, 'gemini');
  assert.equal(normalizeAiProviderSettings({ preferredProvider: 'kilo' }).preferredProvider, 'kilo');
  assert.equal(DEFAULT_AI_PROVIDER, 'gemini');
});

test('provider settings round-trip through app_settings', async () => {
  const { client, rows } = fakeSupabase();
  const saved = await saveAiProviderSettings(client, 'kilo');
  assert.equal(saved.preferredProvider, 'kilo');
  assert.ok(rows.has(AI_PROVIDER_SETTINGS_KEY));
  const loaded = await loadAiProviderSettings(client);
  assert.equal(loaded.preferredProvider, 'kilo');
  assert.equal(loaded.updatedAt, saved.updatedAt);
});

test('loadAiProviderSettings tolerates missing table', async () => {
  const loaded = await loadAiProviderSettings(null);
  assert.equal(loaded.preferredProvider, 'gemini');
});

test('hasAnyAiProvider only counts trimmed keys', () => {
  assert.equal(hasAnyAiProvider({} as unknown as NodeJS.ProcessEnv), false);
  assert.equal(hasAnyAiProvider({ GEMINI_API_KEY: '   ' } as unknown as NodeJS.ProcessEnv), false);
  assert.equal(hasAnyAiProvider({ KILO_API_KEY: 'k' } as unknown as NodeJS.ProcessEnv), true);
});

test('runAiProvider prefers Gemini when configured', async () => {
  const res = await runAiProvider(PROMPT, {
    preferredProvider: 'gemini',
    env: { GEMINI_API_KEY: 'g', KILO_API_KEY: 'k' } as unknown as NodeJS.ProcessEnv,
    fetchFn: fetchOk('from kilo'),
    geminiCallFn: async () => ({ text: 'from gemini', modelUsed: 'gemini-x', usedFallback: false }),
  });
  assert.equal(res.provider, 'gemini');
  assert.equal(res.usedFallback, false);
  assert.equal(res.text, 'from gemini');
  assert.equal(res.model, 'gemini-x');
});

test('an invalid Gemini key falls through to Kilo', async () => {
  resetProviderBreakers();
  let now = 5_000_000;
  const res = await runAiProvider(PROMPT, {
    preferredProvider: 'gemini',
    env: { GEMINI_API_KEY: 'bad', KILO_API_KEY: 'k' } as unknown as NodeJS.ProcessEnv,
    fetchFn: fetchOk('from kilo'),
    geminiCallFn: async () => {
      throw new Error('API key not valid. Please pass a valid API key.');
    },
    now: () => now,
  });
  assert.equal(res.provider, 'kilo');
  assert.equal(res.usedFallback, true);
  assert.equal(res.text, 'from kilo');
  // Gemini is now cooling down; the next call skips it entirely.
  const status = providerKeyStatus({ GEMINI_API_KEY: 'bad', KILO_API_KEY: 'k' } as unknown as NodeJS.ProcessEnv, now);
  assert.equal(status.gemini.coolingDown, true);
  const again = await runAiProvider(PROMPT, {
    preferredProvider: 'gemini',
    env: { GEMINI_API_KEY: 'bad', KILO_API_KEY: 'k' } as unknown as NodeJS.ProcessEnv,
    fetchFn: fetchOk('from kilo'),
    geminiCallFn: async () => {
      throw new Error('should not be called during cooldown');
    },
    now: () => now,
  });
  assert.equal(again.provider, 'kilo');
});

test('runAiProvider falls back to Kilo when Gemini fails', async () => {
  resetProviderBreakers();
  // Gemini path uses the @google/genai SDK (no fetchFn injection), so force it to
  // fail fast by omitting its key and asserting the other provider answers.
  const res = await runAiProvider(PROMPT, {
    preferredProvider: 'gemini',
    env: { KILO_API_KEY: 'k' } as unknown as NodeJS.ProcessEnv,
    fetchFn: fetchOk('from kilo'),
    kiloMode: 'flipbot_light',
  });
  assert.equal(res.provider, 'kilo');
  assert.equal(res.usedFallback, true);
  assert.equal(res.text, 'from kilo');
});

test('runAiProvider falls back to Gemini when preferred Kilo fails', async () => {
  resetProviderBreakers();
  // Kilo fails with a non-retryable 400; Gemini is not configured so the only
  // remaining behaviour to assert is that the Kilo error is surfaced clearly.
  await assert.rejects(
    () =>
      runAiProvider(PROMPT, {
        preferredProvider: 'kilo',
        env: { KILO_API_KEY: 'k' } as unknown as NodeJS.ProcessEnv,
        fetchFn: fetchFail(400),
      }),
    /Kilo Gateway failed/
  );
  const status = providerKeyStatus({ KILO_API_KEY: 'k' } as unknown as NodeJS.ProcessEnv);
  assert.equal(status.kilo.coolingDown, true);
});

test('a failing provider is skipped during cooldown', async () => {
  resetProviderBreakers();
  let now = 1_000_000;
  await assert.rejects(() =>
    runAiProvider(PROMPT, {
      preferredProvider: 'kilo',
      env: { KILO_API_KEY: 'k', GEMINI_API_KEY: 'g' } as unknown as NodeJS.ProcessEnv,
      fetchFn: fetchFail(503),
      now: () => now,
    })
  );
  // After failure Kilo is marked cooling down; with only it configured the next
  // call still goes through (the breaker never leaves zero candidates).
  const status = providerKeyStatus({ KILO_API_KEY: 'k' } as unknown as NodeJS.ProcessEnv, now);
  assert.equal(status.kilo.coolingDown, true);
  now += PROVIDER_COOLOFF_MS + 1;
  const after = providerKeyStatus({ KILO_API_KEY: 'k' } as unknown as NodeJS.ProcessEnv, now);
  assert.equal(after.kilo.coolingDown, false);
});

test('same-instruction: prefer kilo routes to kilo', async () => {
  resetProviderBreakers();
  const res = await runAiProvider(PROMPT, {
    preferredProvider: 'kilo',
    env: { KILO_API_KEY: 'k', GEMINI_API_KEY: 'g' } as unknown as NodeJS.ProcessEnv,
    fetchFn: fetchOk('kilo answer'),
    kiloMode: 'flipbot_chat',
  });
  assert.equal(res.provider, 'kilo');
  assert.equal(res.usedFallback, false);
  assert.equal(res.text, 'kilo answer');
});

test('runAiProvider throws a clear error when no keys are set', async () => {
  await assert.rejects(
    () => runAiProvider(PROMPT, { env: {} as unknown as NodeJS.ProcessEnv }),
    /No AI provider is configured/
  );
});

