import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_RUNELITE_BRIDGE_PORT,
  checkRuneLiteBridgeHealth,
  classifyBridgeHttpError,
  classifyBridgeNetworkError,
  getSavedBridgePort,
  loadBridgeToken,
  saveBridgePort,
  saveBridgeToken,
  sendFlipToRuneLite,
} from './runelite-bridge.ts';

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    },
    removeItem(key: string): void {
      store.delete(key);
    },
  };
}

function withMockBrowser<T>(
  opts: { origin?: string; protocol?: string },
  fn: () => Promise<T> | T
): Promise<T> | T {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const storage = createMemoryStorage();
  (globalThis as Record<string, unknown>).window = {
    localStorage: storage,
    location: {
      origin: opts.origin ?? 'https://ge-terminal.vercel.app',
      protocol: opts.protocol ?? 'https:',
    },
  };
  const cleanup = () => {
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  };
  try {
    const res = fn();
    if (res && typeof (res as Promise<T>).finally === 'function') {
      return (res as Promise<T>).finally(cleanup);
    }
    cleanup();
    return res;
  } catch (err) {
    cleanup();
    throw err;
  }
}

test('bridge port and token storage validate bounds and trim/clear cleanly', () =>
  withMockBrowser({}, () => {
    assert.equal(getSavedBridgePort(), DEFAULT_RUNELITE_BRIDGE_PORT);
    saveBridgePort(9123);
    assert.equal(getSavedBridgePort(), 9123);

    // Out-of-range ports are ignored
    saveBridgePort(80);
    saveBridgePort(70000);
    assert.equal(getSavedBridgePort(), 9123);

    assert.equal(loadBridgeToken(), '');
    saveBridgeToken('  secret-token-123  ');
    assert.equal(loadBridgeToken(), 'secret-token-123');

    saveBridgeToken('   ');
    assert.equal(loadBridgeToken(), '');
  }));

test('classifyBridgeHttpError formats actionable 401, 403, and 413 messages', () =>
  withMockBrowser({ origin: 'https://my-terminal.vercel.app', protocol: 'https:' }, () => {
    assert.match(classifyBridgeHttpError(401), /401/);
    assert.match(classifyBridgeHttpError(401), /Bridge Token/i);

    const err403 = classifyBridgeHttpError(403);
    assert.match(err403, /403/);
    assert.match(err403, /https:\/\/my-terminal\.vercel\.app/);

    assert.match(classifyBridgeHttpError(413), /413/);
    assert.equal(classifyBridgeHttpError(500, 'Internal error'), 'Internal error');
  }));

test('classifyBridgeNetworkError distinguishes timeout and HTTPS guidance', () =>
  withMockBrowser({ origin: 'https://my-terminal.vercel.app', protocol: 'https:' }, () => {
    const timeoutMsg = classifyBridgeNetworkError(8477, true);
    assert.match(timeoutMsg, /Timed out/i);
    assert.match(timeoutMsg, /8477/);

    const httpsMsg = classifyBridgeNetworkError(8477, false);
    assert.match(httpsMsg, /Allowed Origins/i);
    assert.match(httpsMsg, /https:\/\/my-terminal\.vercel\.app/);
  }));

test('checkRuneLiteBridgeHealth attaches X-GE-Terminal-Token and handles 200 & 401', async () => {
  const prevFetch = globalThis.fetch;
  try {
    let seenHeaders: Record<string, string> = {};
    let seenUrl = '';
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenHeaders = (init?.headers as Record<string, string>) ?? {};
      return new Response(
        JSON.stringify({ ok: true, plugin: 'GE Terminal', rsn: 'Zezima', queuedCount: 2 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const okRes = await checkRuneLiteBridgeHealth(8477, 'tok-abc');
    assert.equal(seenUrl, 'http://127.0.0.1:8477/health');
    assert.equal(seenHeaders['X-GE-Terminal-Token'], 'tok-abc');
    assert.equal(okRes.ok, true);
    assert.equal(okRes.rsn, 'Zezima');
    assert.equal(okRes.queuedCount, 2);

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const unauthRes = await checkRuneLiteBridgeHealth(8477, 'wrong-tok');
    assert.equal(unauthRes.ok, false);
    assert.equal(unauthRes.status, 401);
    assert.match(unauthRes.error ?? '', /401/);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('sendFlipToRuneLite validates payload, sends token header, and handles 403', async () => {
  const prevFetch = globalThis.fetch;
  try {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ ok: true, queuedCount: 1 }), { status: 200 });
    }) as typeof fetch;

    const invalid = await sendFlipToRuneLite({
      itemId: -1,
      itemName: 'Abyssal whip',
      buyPrice: 1_500_000,
      sellPrice: 1_580_000,
      quantity: 10,
    });
    assert.equal(invalid.ok, false);
    assert.equal(fetchCalled, false);

    const overflow = await sendFlipToRuneLite({
      itemId: 4151,
      itemName: 'Abyssal whip',
      buyPrice: Number.MAX_SAFE_INTEGER + 10,
      sellPrice: 1_580_000,
      quantity: 10,
    });
    assert.equal(overflow.ok, false);
    assert.equal(fetchCalled, false);

    let postedHeaders: Record<string, string> = {};
    let postedBody = '';
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      postedHeaders = (init?.headers as Record<string, string>) ?? {};
      postedBody = String(init?.body ?? '');
      return new Response(JSON.stringify({ ok: true, queuedCount: 3 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const sent = await sendFlipToRuneLite(
      {
        itemId: 4151,
        itemName: 'Abyssal whip',
        buyPrice: 1_500_000.4,
        sellPrice: 1_580_000.6,
        quantity: 5,
        side: 'buy',
      },
      8477,
      'my-bridge-secret'
    );
    assert.equal(sent.ok, true);
    assert.equal(sent.queuedCount, 3);
    assert.equal(postedHeaders['Content-Type'], 'application/json');
    assert.equal(postedHeaders['X-GE-Terminal-Token'], 'my-bridge-secret');
    assert.deepEqual(JSON.parse(postedBody), {
      itemId: 4151,
      itemName: 'Abyssal whip',
      buyPrice: 1_500_000,
      sellPrice: 1_580_001,
      quantity: 5,
      side: 'buy',
    });

    await withMockBrowser({ origin: 'https://deploy.example.com', protocol: 'https:' }, async () => {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ ok: false, error: 'Forbidden origin' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;

      const forbidden = await sendFlipToRuneLite(
        {
          itemId: 4151,
          itemName: 'Abyssal whip',
          buyPrice: 1_500_000,
          sellPrice: 1_580_000,
          quantity: 5,
        },
        8477,
        'my-bridge-secret'
      );
      assert.equal(forbidden.ok, false);
      assert.equal(forbidden.status, 403);
      assert.match(forbidden.error ?? '', /https:\/\/deploy\.example\.com/);
    });
  } finally {
    globalThis.fetch = prevFetch;
  }
});
