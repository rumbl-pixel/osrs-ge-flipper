import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSessionToken,
  enforceSensitiveRouteAuth,
  isPublicReadOnlyRoute,
  isSensitiveApiPath,
  sanitizeNextRedirectPath,
  SESSION_COOKIE_NAME,
  SlidingWindowRateLimiter,
  verifyBearerTokenEdge,
  verifySameOriginCsrf,
  verifySecretTimingSafe,
  verifySessionToken,
} from './auth.ts';
import {
  buildFlipbotSystemInstruction,
  buildPublicMarketBrief,
  extractMentionedMarketItems,
  formatPublicBriefMarkdown,
  selectReferencedItems,
  stripMarkdownJsonFences,
} from './ai-chat.ts';
import {
  addAllowedAccount,
  isAccountAllowedForSync,
  MAX_FLIPBOT_SYSTEM_PROMPT_LEN,
  MAX_SYNC_ACCOUNTS,
  normalizeAllowedAccounts,
  normalizeFlipbotSystemPrompt,
  removeAllowedAccount,
} from './sync-settings.ts';
import type { MarketItem, MarketSnapshotResponse } from './types.ts';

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
  const origDiscordId = process.env.DISCORD_CLIENT_ID;
  const origDiscordSecret = process.env.DISCORD_CLIENT_SECRET;

  try {
    // 1. Production with APP_ACCESS_KEY unset -> fail closed 503
    delete process.env.APP_ACCESS_KEY;
    delete process.env.APP_SESSION_SECRET;
    delete process.env.DISCORD_CLIENT_ID;
    delete process.env.DISCORD_CLIENT_SECRET;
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
    if (origDiscordId === undefined) delete process.env.DISCORD_CLIENT_ID;
    else process.env.DISCORD_CLIENT_ID = origDiscordId;
    if (origDiscordSecret === undefined) delete process.env.DISCORD_CLIENT_SECRET;
    else process.env.DISCORD_CLIENT_SECRET = origDiscordSecret;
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

test('public read-only market/brief routes are open on GET while private APIs stay strictly locked', () => {
  // Public read-only GET routes
  assert.equal(isPublicReadOnlyRoute('/', 'GET'), true);
  assert.equal(isPublicReadOnlyRoute('/bot', 'GET'), true);
  assert.equal(isPublicReadOnlyRoute('/api/market', 'GET'), true);
  assert.equal(isPublicReadOnlyRoute('/api/market/4151/timeseries', 'GET'), true);
  assert.equal(isPublicReadOnlyRoute('/api/public/brief', 'GET'), true);
  assert.equal(isPublicReadOnlyRoute('/api/public/brief', 'HEAD'), true);

  // Non-GET methods on public paths are NOT treated as public read-only
  assert.equal(isPublicReadOnlyRoute('/', 'POST'), false);
  assert.equal(isPublicReadOnlyRoute('/api/public/brief', 'POST'), false);

  // Private/sensitive endpoints are NEVER public and ARE marked sensitive
  const lockedPaths = [
    '/api/bookkeeping/matches',
    '/api/bookkeeping/mobile-trade',
    '/api/import/flipping-utilities',
    '/api/settings/sync',
    '/api/ai/status',
    '/api/ai/suggest',
    '/api/ai/chat',
    '/api/suggestions/enriched',
    '/api/evidence/plan',
  ];

  for (const path of lockedPaths) {
    assert.equal(isPublicReadOnlyRoute(path, 'GET'), false, `${path} must not be public`);
    assert.equal(isSensitiveApiPath(path), true, `${path} must be marked sensitive`);
  }

  assert.equal(isSensitiveApiPath('/api/market'), false);
  assert.equal(isSensitiveApiPath('/api/public/brief'), false);
});

test('normalizeFlipbotSystemPrompt trims and clamps to 6000 chars', () => {
  assert.equal(normalizeFlipbotSystemPrompt(null), '');
  assert.equal(normalizeFlipbotSystemPrompt('  Keep replies crisp.\r\nUse bullet points.  '), 'Keep replies crisp.\nUse bullet points.');
  assert.equal(
    normalizeFlipbotSystemPrompt('x'.repeat(MAX_FLIPBOT_SYSTEM_PROMPT_LEN + 500)).length,
    MAX_FLIPBOT_SYSTEM_PROMPT_LEN
  );
});

test('allowed account add/remove helpers dedupe case-insensitively and cap the list', () => {
  const base = ['r umbl', 'Lil Rumb'];
  assert.equal(isAccountAllowedForSync('LIL RUMB', base), true);

  const added = addAllowedAccount(base, '  Iron   Main  ');
  assert.equal(added.added, true);
  assert.deepEqual(added.accounts, ['r umbl', 'Lil Rumb', 'Iron Main']);

  const dup = addAllowedAccount(added.accounts, 'R UMBL');
  assert.equal(dup.added, false);
  assert.equal(dup.reason, 'duplicate');
  assert.equal(dup.accounts.length, 3);

  const invalid = addAllowedAccount(base, '   ');
  assert.equal(invalid.added, false);
  assert.equal(invalid.reason, 'invalid');

  assert.deepEqual(removeAllowedAccount(base, 'lil rumb'), ['r umbl']);
  assert.deepEqual(removeAllowedAccount(['r umbl'], 'r umbl'), []);

  const full = Array.from({ length: MAX_SYNC_ACCOUNTS }, (_, i) => `acct${i}`);
  const over = addAllowedAccount(full, 'acct-extra');
  assert.equal(over.added, false);
  assert.equal(over.reason, 'limit');
  assert.equal(normalizeAllowedAccounts([...full, 'overflow']).length, MAX_SYNC_ACCOUNTS);
});

test('public brief builder, markdown formatter, and Flipbot item helpers work cleanly', () => {
  const sampleItems: MarketItem[] = [
    {
      id: 26219,
      name: "Osmumten's fang",
      icon: 'fang.png',
      members: true,
      buyLimit: 8,
      highAlch: 100_000,
      buyPrice: 12_000_000,
      sellPrice: 12_400_000,
      highTime: 1_800_000_000,
      lowTime: 1_800_000_000,
      tax: 248_000,
      netMargin: 152_000,
      roiPct: 1.27,
      volume1h: 240,
      volume24h: 4_800,
      avgHigh24h: 12_600_000,
      avgLow24h: 12_250_000,
      change24hGp: -225_000,
      change24hPct: -1.8,
      potential4hProfit: 1_216_000,
      score: 84,
      tier: 'Prime',
    },
    {
      id: 4151,
      name: 'Abyssal whip',
      icon: 'whip.png',
      members: true,
      buyLimit: 70,
      highAlch: 72_000,
      buyPrice: 1_500_000,
      sellPrice: 1_560_000,
      highTime: 1_800_000_000,
      lowTime: 1_800_000_000,
      tax: 31_200,
      netMargin: 28_800,
      roiPct: 1.92,
      volume1h: 180,
      volume24h: 3_600,
      avgHigh24h: 1_580_000,
      avgLow24h: 1_520_000,
      change24hGp: -20_000,
      change24hPct: -1.3,
      potential4hProfit: 2_016_000,
      score: 79,
      tier: 'Strong',
    },
  ];

  const snapshot: MarketSnapshotResponse = {
    updatedAt: '2026-12-04T00:00:00.000Z',
    totalItems: sampleItems.length,
    items: sampleItems,
    topGainers: [],
    topLosers: [],
    topPicks: sampleItems,
  };

  const brief = buildPublicMarketBrief(snapshot, { cash: 50_000_000, query: 'fang', limit: 10 });
  assert.equal(brief.searchMatches.length, 1);
  assert.equal(brief.searchMatches[0].id, 26219);
  assert.equal(brief.searchMatches[0].icon, 'fang.png');
  assert.ok(brief.taxRule.includes('2%'));

  const md = formatPublicBriefMarkdown(brief);
  assert.ok(md.includes('OSRS Grand Exchange Live Market Brief'));
  assert.ok(md.includes("Osmumten's fang"));
  assert.ok(md.includes('5,000,000 GP'));

  const mentioned = extractMentionedMarketItems('Is fang worth flipping right now?', sampleItems);
  assert.equal(mentioned[0]?.id, 26219);

  const sysPrompt = buildFlipbotSystemInstruction('Speak like a concise desk quant.');
  assert.ok(sysPrompt.includes('2% on sells'));
  assert.ok(sysPrompt.includes('Speak like a concise desk quant.'));

  const refs = selectReferencedItems("Look at Osmumten's fang right now.", mentioned, sampleItems, []);
  assert.equal(refs[0]?.id, 26219);
  assert.equal(refs[0]?.icon, 'fang.png');

  assert.equal(stripMarkdownJsonFences('```json\n{"ok":true}\n```'), '{"ok":true}');
});
