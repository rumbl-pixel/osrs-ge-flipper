import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDiscordAuthorizeUrl,
  DISCORD_AUTHORIZE_URL,
  discordRedirectUriForRequest,
  getDiscordAuthConfig,
  isDiscordAuthConfigured,
  isDiscordUserAllowed,
  parseDiscordAllowedUserIds,
  parseDiscordUser,
} from './discord-auth.ts';
import {
  createSessionToken,
  enforceSensitiveRouteAuth,
  getSessionSecret,
  isAuthConfigured,
  SESSION_COOKIE_NAME,
} from './auth.ts';

test('Discord config requires both a client id and secret', () => {
  assert.equal(isDiscordAuthConfigured({}), false);
  assert.equal(isDiscordAuthConfigured({ DISCORD_CLIENT_ID: '123' }), false);
  assert.equal(isDiscordAuthConfigured({ DISCORD_CLIENT_SECRET: 'shh' }), false);
  assert.equal(
    isDiscordAuthConfigured({ DISCORD_CLIENT_ID: '123', DISCORD_CLIENT_SECRET: 'shh' }),
    true
  );

  const config = getDiscordAuthConfig({
    DISCORD_CLIENT_ID: ' 123 ',
    DISCORD_CLIENT_SECRET: ' shh ',
    DISCORD_REDIRECT_URI: ' https://example.com/cb ',
    DISCORD_ALLOWED_USER_IDS: '111, 222',
  });
  assert.equal(config.clientId, '123');
  assert.equal(config.clientSecret, 'shh');
  assert.equal(config.redirectUri, 'https://example.com/cb');
  assert.deepEqual(config.allowedUserIds, ['111', '222']);
  assert.equal(config.allowAnyUser, false);
  assert.equal(config.configured, true);
});

test('allowlist parsing supports *, dedupes, and ignores empty entries', () => {
  assert.deepEqual(parseDiscordAllowedUserIds(undefined), {
    ids: [],
    allowAnyUser: false,
  });
  assert.deepEqual(parseDiscordAllowedUserIds('  '), {
    ids: [],
    allowAnyUser: false,
  });
  assert.deepEqual(parseDiscordAllowedUserIds('111, 222, 111'), {
    ids: ['111', '222'],
    allowAnyUser: false,
  });
  assert.deepEqual(parseDiscordAllowedUserIds('*, 111'), {
    ids: ['111'],
    allowAnyUser: true,
  });
});

test('redirect URI defaults to the request origin callback path', () => {
  assert.equal(
    discordRedirectUriForRequest('https://osrs-ge-flipper.vercel.app', ''),
    'https://osrs-ge-flipper.vercel.app/api/auth/discord/callback'
  );
  assert.equal(
    discordRedirectUriForRequest('http://localhost:3000/', ''),
    'http://localhost:3000/api/auth/discord/callback'
  );
  assert.equal(
    discordRedirectUriForRequest('https://a.example', 'https://b.example/cb'),
    'https://b.example/cb'
  );
});

test('authorize URL includes identify scope, redirect and state but never the secret', () => {
  const url = new URL(
    buildDiscordAuthorizeUrl({
      clientId: 'client-123',
      redirectUri: 'https://app.example/api/auth/discord/callback',
      state: 'state-xyz',
    })
  );

  assert.equal(url.origin + url.pathname, DISCORD_AUTHORIZE_URL);
  assert.equal(url.searchParams.get('client_id'), 'client-123');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('scope'), 'identify');
  assert.equal(url.searchParams.get('state'), 'state-xyz');
  assert.equal(
    url.searchParams.get('redirect_uri'),
    'https://app.example/api/auth/discord/callback'
  );
  assert.equal(url.searchParams.get('client_secret'), null);
});

test('allowlist matching is exact unless * is configured', () => {
  assert.equal(isDiscordUserAllowed('111', { allowedUserIds: ['111'], allowAnyUser: false }), true);
  assert.equal(isDiscordUserAllowed('222', { allowedUserIds: ['111'], allowAnyUser: false }), false);
  assert.equal(isDiscordUserAllowed('', { allowedUserIds: ['111'], allowAnyUser: false }), false);
  assert.equal(isDiscordUserAllowed('999', { allowedUserIds: [], allowAnyUser: true }), true);
  assert.equal(isDiscordUserAllowed('999', { allowedUserIds: [], allowAnyUser: false }), false);
});

test('parseDiscordUser validates the /users/@me payload', () => {
  assert.deepEqual(
    parseDiscordUser({ id: '123', username: 'r umbl', global_name: 'R Umbl' }),
    { id: '123', username: 'r umbl', globalName: 'R Umbl' }
  );
  assert.deepEqual(parseDiscordUser({ id: '123', username: 'r umbl' }), {
    id: '123',
    username: 'r umbl',
    globalName: null,
  });
  assert.equal(parseDiscordUser(null), null);
  assert.equal(parseDiscordUser({}), null);
  assert.equal(parseDiscordUser({ id: 123, username: 'x' }), null);
  assert.equal(parseDiscordUser({ id: '123' }), null);
});

test('Discord-only deployments count as auth-configured and gate on the session cookie', async () => {
  const saved: Record<string, string | undefined> = {
    APP_ACCESS_KEY: process.env.APP_ACCESS_KEY,
    APP_SESSION_SECRET: process.env.APP_SESSION_SECRET,
    DISCORD_CLIENT_ID: process.env.DISCORD_CLIENT_ID,
    DISCORD_CLIENT_SECRET: process.env.DISCORD_CLIENT_SECRET,
    VERCEL_ENV: process.env.VERCEL_ENV,
    ALLOW_UNAUTHENTICATED_LOCAL: process.env.ALLOW_UNAUTHENTICATED_LOCAL,
  };

  try {
    delete process.env.APP_ACCESS_KEY;
    delete process.env.APP_SESSION_SECRET;
    delete process.env.ALLOW_UNAUTHENTICATED_LOCAL;
    process.env.VERCEL_ENV = 'production';
    process.env.DISCORD_CLIENT_ID = 'discord-client';
    process.env.DISCORD_CLIENT_SECRET = 'discord-client-secret';

    assert.equal(isAuthConfigured(), true);
    assert.equal(getSessionSecret(), 'discord-client-secret');

    const unauthenticated = await enforceSensitiveRouteAuth({
      method: 'GET',
      headers: new Headers({ host: 'app.vercel.app' }),
    });
    assert.equal(unauthenticated.ok, false);
    if (!unauthenticated.ok) assert.equal(unauthenticated.status, 401);

    const token = await createSessionToken(getSessionSecret());
    const authenticated = await enforceSensitiveRouteAuth({
      method: 'GET',
      headers: new Headers({
        host: 'app.vercel.app',
        cookie: `${SESSION_COOKIE_NAME}=${token}`,
      }),
    });
    assert.equal(authenticated.ok, true);
    if (authenticated.ok) assert.equal(authenticated.mode, 'session');
  } finally {
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    restore('APP_ACCESS_KEY', saved.APP_ACCESS_KEY);
    restore('APP_SESSION_SECRET', saved.APP_SESSION_SECRET);
    restore('DISCORD_CLIENT_ID', saved.DISCORD_CLIENT_ID);
    restore('DISCORD_CLIENT_SECRET', saved.DISCORD_CLIENT_SECRET);
    restore('VERCEL_ENV', saved.VERCEL_ENV);
    restore('ALLOW_UNAUTHENTICATED_LOCAL', saved.ALLOW_UNAUTHENTICATED_LOCAL);
  }
});
