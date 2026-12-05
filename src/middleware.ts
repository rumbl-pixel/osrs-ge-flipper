import { NextRequest, NextResponse } from 'next/server';
import {
  getSessionSecret,
  isAuthConfigured,
  isPublicReadOnlyRoute,
  isSensitiveApiPath,
  SESSION_COOKIE_NAME,
  shouldFailClosedProduction,
  verifyBearerTokenEdge,
  verifySameOriginCsrf,
  verifySecretTimingSafe,
  verifySessionToken,
} from '@/lib/auth';

const PUBLIC_EXACT_PATHS = new Set([
  '/login',
  '/manifest.json',
  '/favicon.ico',
  '/icon-192.svg',
  '/icon-512.svg',
  '/robots.txt',
]);

function isPublicAssetOrAuthPath(pathname: string): boolean {
  if (PUBLIC_EXACT_PATHS.has(pathname)) return true;
  if (pathname.startsWith('/_next/')) return true;
  if (pathname === '/api/auth' || pathname.startsWith('/api/auth/')) return true;
  if (pathname === '/api/trades' || pathname.startsWith('/api/trades/')) return true;
  if (/\.(?:svg|png|jpg|jpeg|webp|ico|webmanifest)$/i.test(pathname)) return true;
  return false;
}

export async function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;

  if (isPublicAssetOrAuthPath(pathname)) {
    return NextResponse.next();
  }

  // Public read-only market scanner, Gemini Gem brief page (/bot), Wiki market proxy,
  // and /api/public/** read-only brief feed require zero personal/Supabase data.
  if (isPublicReadOnlyRoute(pathname, req.method)) {
    return NextResponse.next();
  }

  const isApi = pathname.startsWith('/api/');
  const isBearerAllowedRoute =
    pathname === '/api/import/flipping-utilities' ||
    (pathname === '/api/settings/sync' && req.method.toUpperCase() === 'GET') ||
    pathname === '/api/share';

  // Allow RuneLite / local watcher bearer-authenticated imports & sync config reads
  if (isBearerAllowedRoute) {
    const ingestToken = process.env.TRADES_INGEST_TOKEN?.trim();
    const shareToken = process.env.SHARE_READ_TOKEN?.trim();
    const token =
      pathname === '/api/share' ? shareToken : ingestToken;
    if (
      token &&
      (await verifyBearerTokenEdge(req.headers.get('authorization'), token))
    ) {
      return NextResponse.next();
    }
    // Also accept ?token= query param for /api/share
    if (pathname === '/api/share') {
      const queryToken = req.nextUrl.searchParams.get('token');
      if (
        shareToken &&
        (await verifySecretTimingSafe(queryToken, shareToken))
      ) {
        return NextResponse.next();
      }
    }
  }

  // Case 1: passcode or Discord OAuth configured -> enforce signed session cookie + CSRF
  if (isAuthConfigured()) {
    const sessionToken = req.cookies.get(SESSION_COOKIE_NAME)?.value;
    const valid = await verifySessionToken(sessionToken, getSessionSecret());

    if (!valid) {
      if (isApi) {
        return NextResponse.json(
          {
            error: 'UNAUTHORIZED',
            message: 'Authentication required. Sign in at /login.',
          },
          { status: 401, headers: { 'Cache-Control': 'private, no-store' } }
        );
      }
      const loginUrl = req.nextUrl.clone();
      loginUrl.pathname = '/login';
      const target = `${pathname}${search || ''}`;
      loginUrl.search =
        target && target !== '/' ? `?next=${encodeURIComponent(target)}` : '';
      return NextResponse.redirect(loginUrl);
    }

    const csrf = verifySameOriginCsrf({ method: req.method, headers: req.headers });
    if (!csrf.ok) {
      return NextResponse.json(
        { error: 'CSRF_REJECTED', message: csrf.reason },
        { status: 403 }
      );
    }

    return NextResponse.next();
  }

  // Case 2: no auth configured in production -> fail closed on all sensitive private APIs
  if (shouldFailClosedProduction() && isSensitiveApiPath(pathname)) {
    return NextResponse.json(
      {
        error: 'APP_AUTH_NOT_CONFIGURED',
        message:
          'Configure APP_ACCESS_KEY or Discord OAuth before accessing private endpoints in production.',
      },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  // Case 3: Local dev without APP_ACCESS_KEY (or ALLOW_UNAUTHENTICATED_LOCAL=true)
  // Still enforce CSRF protection on state-changing API requests.
  if (isApi) {
    const csrf = verifySameOriginCsrf({ method: req.method, headers: req.headers });
    if (!csrf.ok) {
      return NextResponse.json(
        { error: 'CSRF_REJECTED', message: csrf.reason },
        { status: 403 }
      );
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|manifest.json|icon-192.svg|icon-512.svg).*)',
  ],
};
