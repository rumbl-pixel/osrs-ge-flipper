import test from 'node:test';
import assert from 'node:assert/strict';
import {
  callKiloStrategist,
  resolveModelForMode,
  STRATEGIST_MODEL_CONFIG,
  type KiloMessage,
} from './kiloRouter.ts';

const ENV: NodeJS.ProcessEnv = {
  ...process.env,
  KILO_API_KEY: 'test-key',
  KILO_GATEWAY_BASE_URL: 'https://api.kilo.ai/api/gateway',
};

function makeMessages(): KiloMessage[] {
  return [
    { role: 'system', content: 'system' },
    { role: 'user', content: 'input' },
  ];
}

function okResponse(content: string, id = 'resp-1') {
  return {
    id,
    choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
  };
}

test('resolveModelForMode returns tiered defaults', () => {
  assert.equal(
    resolveModelForMode('flip_scan', ENV).defaultModel,
    '~anthropic/claude-haiku-latest'
  );
  assert.equal(
    resolveModelForMode('flip_scan', ENV).fallbackModel,
    '~deepseek/deepseek-v4-flash-latest'
  );
  assert.equal(
    resolveModelForMode('catalyst_audit', ENV).defaultModel,
    '~deepseek/deepseek-pro-latest'
  );
  assert.ok(STRATEGIST_MODEL_CONFIG.flip_scan.maxTokens === 800);
  assert.ok(STRATEGIST_MODEL_CONFIG.catalyst_audit.maxTokens === 1200);
});

test('resolveModelForMode honors env override', () => {
  const cfg = resolveModelForMode('flip_scan', {
    ...ENV,
    KILO_MODEL_FLIP_SCAN: 'custom/model',
  });
  assert.equal(cfg.defaultModel, 'custom/model');
  assert.equal(cfg.fallbackModel, '~deepseek/deepseek-v4-flash-latest');
});

test('callKiloStrategist returns primary model result on success', async () => {
  let requestedModel = '';
  const fetchFn = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { model: string };
    requestedModel = body.model;
    return new Response(JSON.stringify(okResponse('{"ok":true}')), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const result = await callKiloStrategist({
    mode: 'flip_scan',
    messages: makeMessages(),
    env: ENV,
    fetchFn,
  });

  assert.equal(result.usedFallback, false);
  assert.equal(result.attempts, 1);
  assert.equal(requestedModel, '~anthropic/claude-haiku-latest');
  assert.equal(result.text, '{"ok":true}');
  assert.equal(result.inputTokens, 100);
  assert.equal(result.outputTokens, 50);
  assert.ok(result.estimatedCostUsd !== null);
});

test('callKiloStrategist falls back on 429 then succeeds', async () => {
  const calls: string[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { model: string };
    calls.push(body.model);
    if (body.model === '~anthropic/claude-haiku-latest') {
      return new Response(JSON.stringify({ error: { message: 'rate limited' } }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify(okResponse('{"ok":true}')), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const result = await callKiloStrategist({
    mode: 'flip_scan',
    messages: makeMessages(),
    env: ENV,
    fetchFn,
  });

  assert.equal(result.usedFallback, true);
  assert.equal(result.attempts, 2);
  assert.deepEqual(calls, ['~anthropic/claude-haiku-latest', '~deepseek/deepseek-v4-flash-latest']);
});

test('callKiloStrategist falls back on 500 then succeeds', async () => {
  const calls: string[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { model: string };
    calls.push(body.model);
    if (calls.length === 1) {
      return new Response(null, { status: 503, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify(okResponse('{"ok":true}')), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const result = await callKiloStrategist({
    mode: 'slot_triage',
    messages: makeMessages(),
    env: ENV,
    fetchFn,
  });

  assert.equal(result.usedFallback, true);
  assert.deepEqual(calls, ['~anthropic/claude-haiku-latest', '~deepseek/deepseek-v4-flash-latest']);
});

test('callKiloStrategist falls back on 404 unknown model then succeeds', async () => {
  const calls: string[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { model: string };
    calls.push(body.model);
    if (calls.length === 1) {
      return new Response(JSON.stringify({ error: "The requested model does not exist" }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify(okResponse('{"ok":true}')), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const result = await callKiloStrategist({
    mode: 'flip_scan',
    messages: makeMessages(),
    env: ENV,
    fetchFn,
  });

  assert.equal(result.usedFallback, true);
  assert.deepEqual(calls, ['~anthropic/claude-haiku-latest', '~deepseek/deepseek-v4-flash-latest']);
});

test('callKiloStrategist does not fall back on non-retryable 4xx', async () => {
  let calls = 0;
  const fetchFn = (async () => {
    calls += 1;
    return new Response(JSON.stringify({ error: { message: 'bad request' } }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  await assert.rejects(
    () =>
      callKiloStrategist({
        mode: 'flip_scan',
        messages: makeMessages(),
        env: ENV,
        fetchFn,
      }),
    /Kilo Gateway 400/
  );
  assert.equal(calls, 1);
});

test('callKiloStrategist throws when api key missing', async () => {
  await assert.rejects(
    () =>
      callKiloStrategist({
        mode: 'flip_scan',
        messages: makeMessages(),
        env: { ...process.env, KILO_API_KEY: '' },
        fetchFn: fetch,
      }),
    /KILO_API_KEY/
  );
});

test('callKiloStrategist does not mutate numeric input message', async () => {
  const messages = makeMessages();
  const original = JSON.stringify(messages);

  const fetchFn = (async () => {
    return new Response(JSON.stringify(okResponse('{"ok":true}')), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  await callKiloStrategist({ mode: 'flip_scan', messages, env: ENV, fetchFn });

  assert.equal(JSON.stringify(messages), original);
});

test('flipbot_chat uses Opus 5 primary, Sonnet fallback, 1600 token budget', () => {
  const cfg = resolveModelForMode('flipbot_chat', ENV);
  assert.equal(cfg.defaultModel, 'anthropic/claude-opus-5');
  assert.equal(cfg.fallbackModel, '~anthropic/claude-sonnet-latest');
  assert.equal(cfg.maxTokens, 1600);
});

test('flipbot_chat honors KILO_MODEL_FLIPBOT override', () => {
  const cfg = resolveModelForMode('flipbot_chat', { ...ENV, KILO_MODEL_FLIPBOT: '~openai/gpt-chat-latest' });
  assert.equal(cfg.defaultModel, '~openai/gpt-chat-latest');
});

test('callKiloStrategist flipbot_chat falls back to Sonnet on 503 from Opus', async () => {
  const calls: string[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { model: string };
    calls.push(body.model);
    if (calls.length === 1) {
      return new Response(null, { status: 503 });
    }
    return new Response(JSON.stringify(okResponse('Flipbot reply')), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const result = await callKiloStrategist({
    mode: 'flipbot_chat',
    messages: makeMessages(),
    env: ENV,
    fetchFn,
  });

  assert.equal(result.usedFallback, true);
  assert.equal(result.text, 'Flipbot reply');
  assert.deepEqual(calls, ['anthropic/claude-opus-5', '~anthropic/claude-sonnet-latest']);
});

test('flipbot_light uses near-free primary with Haiku fallback', () => {
  const cfg = resolveModelForMode('flipbot_light', {} as NodeJS.ProcessEnv);
  assert.equal(cfg.defaultModel, 'kilo-auto/free');
  assert.equal(cfg.fallbackModel, '~anthropic/claude-haiku-latest');
});

