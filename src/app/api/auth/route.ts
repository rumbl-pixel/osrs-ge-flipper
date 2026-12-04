import { NextRequest, NextResponse } from 'next/server';
import {
  buildSessionCookieAttributes,
  checkApiRateLimit,
  createSessionToken,
  getAppAccessKey,
  getClientIp,
  getSessionSecret,
  isAuthConfigured,
  SESSION_COOKIE_NAME,
  shouldFailClosedProduction,
  verifySameOriginCsrf,
  verifySecretTimingSafe,
  verifySessionToken,
} from '@/lib/auth';
import { isDiscordAuthConfigured } from '@/lib/discord-auth';

export const runtime = 'nodejs';

const LOGIN_RATE_LIMIT = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

export async function GET(req: NextRequest) {
  const authConfigured = isAuthConfigured();
  const cookieVal = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  const authenticated = authConfigured
    ? await verifySessionToken(cookieVal, getSessionSecret())
    : !shouldFailClosedProduction();

  const failClosed = shouldFailClosedProduction();
  return NextResponse.json(
    {
      authEnabled: authConfigured,
      authRequired: authConfigured || failClosed,
      authenticated,
      failClosedProduction: failClosed,
      discordEnabled: isDiscordAuthConfigured(),
      passcodeEnabled: Boolean(getAppAccessKey()),
    },
    {
      status: 200,
      headers: { 'Cache-Control': 'private, no-store' },
    }
  );
}

export async function POST(req: NextRequest) {
  const csrf = verifySameOriginCsrf({ method: req.method, headers: req.headers });
  if (!csrf.ok) {
    return NextResponse.json(
      { error: 'CSRF_REJECTED', message: csrf.reason },
      { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const clientIp = getClientIp(req.headers);
  const rate = checkApiRateLimit('auth-login', clientIp, {
    limit: LOGIN_RATE_LIMIT,
    windowMs: LOGIN_WINDOW_MS,
  });
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: 'RATE_LIMITED',
        message: 'Too many sign-in attempts. Please wait and try again.',
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(rate.retryAfterSeconds),
          'Cache-Control': 'private, no-store',
        },
      }
    );
  }

  const expectedKey = getAppAccessKey();
  if (!expectedKey) {
    return NextResponse.json(
      {
        error: 'AUTH_NOT_CONFIGURED',
        message:
          'Passcode sign-in is not configured. Use Discord sign-in or set APP_ACCESS_KEY.',
      },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  let passcode = '';
  try {
    const raw: unknown = await req.json();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return NextResponse.json(
        { error: 'INVALID_BODY', message: 'Request body must be a JSON object.' },
        { status: 400 }
      );
    }
    const body = raw as Record<string, unknown>;
    if (typeof body.passcode !== 'string' || body.passcode.trim().length === 0) {
      return NextResponse.json(
        { error: 'PASSCODE_REQUIRED', message: 'Passcode is required.' },
        { status: 400 }
      );
    }
    passcode = body.passcode.trim();
  } catch {
    return NextResponse.json(
      { error: 'INVALID_JSON', message: 'Invalid JSON body.' },
      { status: 400 }
    );
  }

  const ok = await verifySecretTimingSafe(passcode, expectedKey);
  if (!ok) {
    return NextResponse.json(
      { error: 'INVALID_PASSCODE', message: 'Invalid access passcode.' },
      { status: 401, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const token = await createSessionToken(getSessionSecret());
  const res = NextResponse.json(
    { ok: true },
    { status: 200, headers: { 'Cache-Control': 'private, no-store' } }
  );
  res.cookies.set({
    ...buildSessionCookieAttributes(),
    value: token,
  });
  return res;
}

export async function DELETE(req: NextRequest) {
  const csrf = verifySameOriginCsrf({ method: req.method, headers: req.headers });
  if (!csrf.ok) {
    return NextResponse.json(
      { error: 'CSRF_REJECTED', message: csrf.reason },
      { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const res = NextResponse.json(
    { ok: true },
    { status: 200, headers: { 'Cache-Control': 'private, no-store' } }
  );
  res.cookies.set({
    ...buildSessionCookieAttributes(0),
    value: '',
  });
  return res;
}
