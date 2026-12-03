import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSessionToken,
  enforceSensitiveRouteAuth,
  sanitizeNextRedirectPath,
  SESSION_COOKIE_NAME,
  SlidingWindowRateLimiter,
  verifyBearerTokenEdge,
  verifySameOriginCsrf,
  verifySecretTimingSafe,
  verifySessionToken,
} from './auth.ts';

test('createSessionToken and verifySessionToken enforce HMAC signature and expiry', async () => {
  const secret = 'super-secret-signing-key-2026';
  const now = 1_800_000_000;
  const token = await createSessionToken(secret, now, 3600);

  assert.equal(await verifySessionToken(token, secret, now + 100), true);
  assert.equal(await verifySessionToken(token, 'wrong-secret', now + 100), false);
  assert.equal(await verifySessionToken(token, secret, now + 3601), false);
  assert.equal(await verifySessionToken(token, secret, now - 120), false);

  // Tampering any segment invalidates the HMAC
  const parts = token.split('.');
  parts[2] = String(now + 999999);
  assert.equal(await verifySessionToken(parts.join('.'), secret, now + 100), false);
  assert.equal(await verifySessionToken('invalid-token', secret, now), false);
});

test('verifySecretTimingSafe and verifyBearerTokenEdge handle case-insensitive scheme and mismatches', async () => {
  assert.equal(await verifySecretTimingSafe('abc123', 'abc123'), true);
  assert.equal(await verifySecretTimingSafe('abc123', 'abc124'), false);
  assert.equal(await verifySecretTimingSafe('short', 'much-longer-secret'), false);
  assert.equal(await verifySecretTimingSafe('', 'abc'), false);

  assert.equal(await verifyBearerTokenEdge('Bearer tok-xyz', 'tok-xyz'), true);
  assert.equal(await verifyBearerTokenEdge('bearer   tok-xyz ', 'tok-xyz'), true);
  assert.equal(await verifyBearerTokenEdge('Basic tok-xyz', 'tok-xyz'), false);
  assert.equal(await verifyBearerTokenEdge('Bearer wrong', 'tok-xyz'), false);
  assert.equal(await verifyBearerTokenEdge(null, 'tok-xyz'), false);
});

test('verifySameOriginCsrf permits safe methods and same-origin POSTs while blocking cross-site', () => {
  assert.equal(
    verifySameOriginCsrf({
      method: 'GET',
      headers: new Headers({ origin: 'https://evil.example', host: 'app.vercel.app' }),
    }).ok,
    true
  );

  assert.equal(
    verifySameOriginCsrf({
      method: 'POST',
      headers: new Headers({
        origin: 'https://app.vercel.app',
        host: 'app.vercel.app',
        'sec-fetch-site': 'same-origin',
      }),
    }).ok,
    true
  );

  assert.equal(
    verifySameOriginCsrf({
      method: 'POST',
      headers: new Headers({
        origin: 'https://custom.domain.com',
        'x-forwarded-host': 'custom.domain.com',
        host: 'internal.vercel.app',
      }),
    }).ok,
    true
  );

  assert.equal(
    verifySameOriginCsrf({
      method: 'POST',
      headers: new Headers({
        origin: 'https://evil.example',
        host: 'app.vercel.app',
      }),
    }).ok,
    false
  );

  assert.equal(
    verifySameOriginCsrf({
      method: 'POST',
      headers: new Headers({
        origin: 'null',
        host: 'app.vercel.app',
      }),
    }).ok,
    false
  );

  assert.equal(
    verifySameOriginCsrf({
      method: 'POST',
      headers: new Headers({
        host: 'app.vercel.app',
        'sec-fetch-site': 'cross-site',
      }),
    }).ok,
    false
  );

  assert.equal(
    verifySameOriginCsrf({
      method: 'DELETE',
      headers: new Headers({
        referer: 'https://evil.example/attack',
        host: 'app.vercel.app',
      }),
    }).ok,
    false
  );
});

test('sanitizeNextRedirectPath blocks open redirects', () => {
  assert.equal(sanitizeNextRedirectPath('/'), '/');
  assert.equal(sanitizeNextRedirectPath('/?item=4151'), '/?item=4151');
  assert.equal(sanitizeNextRedirectPath('//evil.example/phish'), '/');
  assert.equal(sanitizeNextRedirectPath('/\\evil.example'), '/');
  assert.equal(sanitizeNextRedirectPath('https://evil.example'), '/');
  assert.equal(sanitizeNextRedirectPath('/login'), '/');
  assert.equal(sanitizeNextRedirectPath('/api/auth'), '/');
});

test('SlidingWindowRateLimiter enforces limits, computes Retry-After, and resets after window', () => {
  const limiter = new SlidingWindowRateLimiter(10);
  const t0 = 1_700_000_000_000;

  const r1 = limiter.check('k', { limit: 2, windowMs: 10_000, nowMs: t0 });
  const r2 = limiter.check('k', { limit: 2, windowMs: 10_000, nowMs: t0 + 1000 });
  const r3 = limiter.check('k', { limit: 2, windowMs: 10_000, nowMs: t0 + 2000 });

  assert.equal(r1.allowed, true);
  assert.equal(r1.remaining, 1);
  assert.equal(r2.allowed, true);
  assert.equal(r2.remaining, 0);
  assert.equal(r3.allowed, false);
  assert.equal(r3.retryAfterSeconds, 8);

  const r4 = limiter.check('k', { limit: 2, windowMs: 10_000, nowMs: t0 + 10_001 });
  assert.equal(r4.allowed, true);
});

test('enforceSensitiveRouteAuth handles session cookie, bearer import bypass, and production fail-closed', async () => {
  const origAccess = process.env.APP_ACCESS_KEY;
  const origSecret = process.env.APP_SESSION_SECRET;
  const origVercelEnv = process.env.VERCEL_ENV;
  const origNodeEnv = process.env.NODE_ENV;
  const origAllowLocal = process.env.ALLOW_UNAUTHENTICATED_LOCAL;
  const origIngest = process.env.TRADES_INGEST_TOKEN;

  try {
    // 1. Production with APP_ACCESS_KEY unset -> fail closed 503
    delete process.env.APP_ACCESS_KEY;
    delete process.env.APP_SESSION_SECRET;
    process.env.VERCEL_ENV = 'production';
    delete process.env.ALLOW_UNAUTHENTICATED_LOCAL;
    process.env.TRADES_INGEST_TOKEN = 'ingest-secret-token';

    const failClosed = await enforceSensitiveRouteAuth({
      method: 'GET',
      headers: new Headers({ host: 'app.vercel.app' }),
    });
    assert.equal(failClosed.ok, false);
    if (!failClosed.ok) assert.equal(failClosed.status, 503);

    // Bearer bypass works on import route even when APP_ACCESS_KEY is unset
    const bearerOk = await enforceSensitiveRouteAuth(
      {
        method: 'POST',
        headers: new Headers({ authorization: 'Bearer ingest-secret-token' }),
      },
      { allowTradesBearer: true }
    );
    assert.equal(bearerOk.ok, true);
    if (bearerOk.ok) assert.equal(bearerOk.mode, 'bearer');

    // 2. APP_ACCESS_KEY configured -> reject missing cookie (401), accept valid cookie
    process.env.APP_ACCESS_KEY = 'my-passcode-123456';
    const unauth = await enforceSensitiveRouteAuth({
      method: 'GET',
      headers: new Headers({ host: 'app.vercel.app' }),
    });
    assert.equal(unauth.ok, false);
    if (!unauth.ok) assert.equal(unauth.status, 401);

    const token = await createSessionToken('my-passcode-123456');
    const authed = await enforceSensitiveRouteAuth({
      method: 'POST',
      headers: new Headers({
        host: 'app.vercel.app',
        origin: 'https://app.vercel.app',
        cookie: `${SESSION_COOKIE_NAME}=${token}`,
      }),
    });
    assert.equal(authed.ok, true);
    if (authed.ok) assert.equal(authed.mode, 'session');

    // Valid cookie but cross-origin POST -> 403 CSRF
    const csrfBlocked = await enforceSensitiveRouteAuth({
      method: 'POST',
      headers: new Headers({
        host: 'app.vercel.app',
        origin: 'https://attacker.example',
        cookie: `${SESSION_COOKIE_NAME}=${token}`,
      }),
    });
    assert.equal(csrfBlocked.ok, false);
    if (!csrfBlocked.ok) assert.equal(csrfBlocked.status, 403);
  } finally {
    if (origAccess === undefined) delete process.env.APP_ACCESS_KEY;
    else process.env.APP_ACCESS_KEY = origAccess;
    if (origSecret === undefined) delete process.env.APP_SESSION_SECRET;
    else process.env.APP_SESSION_SECRET = origSecret;
    if (origVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = origVercelEnv;
    const mutableEnv = process.env as Record<string, string | undefined>;
    if (origNodeEnv === undefined) delete mutableEnv.NODE_ENV;
    else mutableEnv.NODE_ENV = origNodeEnv;
    if (origAllowLocal === undefined) delete process.env.ALLOW_UNAUTHENTICATED_LOCAL;
    else process.env.ALLOW_UNAUTHENTICATED_LOCAL = origAllowLocal;
    if (origIngest === undefined) delete process.env.TRADES_INGEST_TOKEN;
    else process.env.TRADES_INGEST_TOKEN = origIngest;
  }
});
