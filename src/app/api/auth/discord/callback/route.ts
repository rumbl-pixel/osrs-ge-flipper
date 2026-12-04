import { NextRequest, NextResponse } from 'next/server';
import {
  buildSessionCookieAttributes,
  checkApiRateLimit,
  createSessionToken,
  getClientIp,
  getSessionSecret,
  isProductionDeployment,
  sanitizeNextRedirectPath,
  verifySecretTimingSafe,
} from '@/lib/auth';
import {
  DISCORD_OAUTH_COOKIE_PATH,
  DISCORD_OAUTH_NEXT_COOKIE,
  DISCORD_OAUTH_STATE_COOKIE,
  DISCORD_TOKEN_URL,
  DISCORD_USER_URL,
  discordRedirectUriForRequest,
  getDiscordAuthConfig,
  isDiscordUserAllowed,
  parseDiscordUser,
  type DiscordUser,
} from '@/lib/discord-auth';

export const runtime = 'nodejs';

const CALLBACK_RATE_LIMIT = 30;
const CALLBACK_WINDOW_MS = 15 * 60 * 1000;

function clearOAuthCookies(res: NextResponse) {
  const options = {
    httpOnly: true,
    secure: isProductionDeployment(),
    sameSite: 'lax' as const,
    path: DISCORD_OAUTH_COOKIE_PATH,
    maxAge: 0,
  };
  res.cookies.set({ ...options, name: DISCORD_OAUTH_STATE_COOKIE, value: '' });
  res.cookies.set({ ...options, name: DISCORD_OAUTH_NEXT_COOKIE, value: '' });
}

function readNextPath(req: NextRequest): string {
  const raw = req.cookies.get(DISCORD_OAUTH_NEXT_COOKIE)?.value;
  if (!raw || !/^[A-Za-z0-9_-]+$/.test(raw)) return '/';
  try {
    return sanitizeNextRedirectPath(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    return '/';
  }
}

export async function GET(req: NextRequest) {
  const origin = req.nextUrl.origin;
  const config = getDiscordAuthConfig();

  const fail = (code: string, extra?: Record<string, string>) => {
    const url = new URL('/login', origin);
    url.searchParams.set('error', code);
    const retryNext = readNextPath(req);
    if (retryNext !== '/') url.searchParams.set('next', retryNext);
    for (const [key, value] of Object.entries(extra ?? {})) {
      url.searchParams.set(key, value);
    }
    const res = NextResponse.redirect(url);
    clearOAuthCookies(res);
    return res;
  };

  if (!config.configured) return fail('discord_not_configured');

  const rate = checkApiRateLimit('discord-callback', getClientIp(req.headers), {
    limit: CALLBACK_RATE_LIMIT,
    windowMs: CALLBACK_WINDOW_MS,
  });
  if (!rate.allowed) return fail('rate_limited');

  const oauthError = req.nextUrl.searchParams.get('error');
  if (oauthError) {
    return fail(oauthError === 'access_denied' ? 'discord_denied' : 'discord_error');
  }

  const code = req.nextUrl.searchParams.get('code')?.trim() ?? '';
  const state = req.nextUrl.searchParams.get('state')?.trim() ?? '';
  const stateCookie = req.cookies.get(DISCORD_OAUTH_STATE_COOKIE)?.value ?? '';

  if (!code || !state || !stateCookie) return fail('discord_state');
  if (!(await verifySecretTimingSafe(state, stateCookie))) return fail('discord_state');

  const redirectUri = discordRedirectUriForRequest(origin, config.redirectUri);

  let accessToken = '';
  try {
    const tokenRes = await fetch(DISCORD_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      }),
      cache: 'no-store',
    });

    if (!tokenRes.ok) {
      console.warn('[discord-auth] token exchange failed', tokenRes.status);
      return fail('discord_unavailable');
    }

    const tokenJson = (await tokenRes.json().catch(() => null)) as {
      access_token?: unknown;
    } | null;
    if (typeof tokenJson?.access_token === 'string' && tokenJson.access_token) {
      accessToken = tokenJson.access_token;
    }
  } catch {
    return fail('discord_unavailable');
  }

  if (!accessToken) return fail('discord_unavailable');

  let user: DiscordUser | null = null;
  try {
    const userRes = await fetch(DISCORD_USER_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: 'no-store',
    });
    if (!userRes.ok) {
      console.warn('[discord-auth] user lookup failed', userRes.status);
      return fail('discord_unavailable');
    }
    user = parseDiscordUser(await userRes.json().catch(() => null));
  } catch {
    return fail('discord_unavailable');
  }

  if (!user) return fail('discord_unavailable');

  if (!isDiscordUserAllowed(user.id, config)) {
    return fail('discord_not_allowed', {
      discord_id: user.id,
      discord_user: user.username,
    });
  }

  const nextPath = readNextPath(req);

  const token = await createSessionToken(getSessionSecret());
  const res = NextResponse.redirect(new URL(nextPath, origin));
  res.cookies.set({
    ...buildSessionCookieAttributes(),
    value: token,
  });
  clearOAuthCookies(res);
  res.headers.set('Cache-Control', 'private, no-store');
  return res;
}
