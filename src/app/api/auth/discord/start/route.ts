import { randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  checkApiRateLimit,
  getClientIp,
  isProductionDeployment,
  sanitizeNextRedirectPath,
} from '@/lib/auth';
import {
  buildDiscordAuthorizeUrl,
  DISCORD_OAUTH_COOKIE_PATH,
  DISCORD_OAUTH_NEXT_COOKIE,
  DISCORD_OAUTH_STATE_COOKIE,
  DISCORD_OAUTH_STATE_TTL_SECONDS,
  discordRedirectUriForRequest,
  getDiscordAuthConfig,
} from '@/lib/discord-auth';

export const runtime = 'nodejs';

const START_RATE_LIMIT = 30;
const START_WINDOW_MS = 15 * 60 * 1000;

export async function GET(req: NextRequest) {
  const origin = req.nextUrl.origin;
  const config = getDiscordAuthConfig();

  if (!config.configured) {
    return NextResponse.redirect(new URL('/login?error=discord_not_configured', origin));
  }

  const rate = checkApiRateLimit('discord-start', getClientIp(req.headers), {
    limit: START_RATE_LIMIT,
    windowMs: START_WINDOW_MS,
  });
  if (!rate.allowed) {
    return NextResponse.redirect(new URL('/login?error=rate_limited', origin));
  }

  const state = randomBytes(24).toString('hex');
  const nextPath = sanitizeNextRedirectPath(req.nextUrl.searchParams.get('next'));
  const redirectUri = discordRedirectUriForRequest(origin, config.redirectUri);
  const authorizeUrl = buildDiscordAuthorizeUrl({
    clientId: config.clientId,
    redirectUri,
    state,
  });

  const res = NextResponse.redirect(authorizeUrl);
  const cookieOptions = {
    httpOnly: true,
    secure: isProductionDeployment(),
    sameSite: 'lax' as const,
    path: DISCORD_OAUTH_COOKIE_PATH,
    maxAge: DISCORD_OAUTH_STATE_TTL_SECONDS,
  };
  res.cookies.set({ ...cookieOptions, name: DISCORD_OAUTH_STATE_COOKIE, value: state });
  res.cookies.set({
    ...cookieOptions,
    name: DISCORD_OAUTH_NEXT_COOKIE,
    value: Buffer.from(nextPath, 'utf8').toString('base64url'),
  });

  return res;
}
