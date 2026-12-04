import {
  getDiscordAuthConfig,
  isDiscordAuthConfigured,
} from './discord-auth.ts';

export const SESSION_COOKIE_NAME = 'ge_terminal_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14; // 14 days

const SESSION_VERSION = 'v1';
const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const SENSITIVE_API_PREFIXES = [
  '/api/bookkeeping',
  '/api/import',
  '/api/settings',
  '/api/ai',
  '/api/suggestions',
  '/api/evidence',
  '/api/plan',
];

const PUBLIC_READONLY_EXACT_PATHS = new Set(['/', '/bot']);
const PUBLIC_READONLY_API_PREFIXES = ['/api/market', '/api/public'];

const encoder = new TextEncoder();

export function getAppAccessKey(): string {
  return process.env.APP_ACCESS_KEY?.trim() || '';
}

export function getSessionSecret(): string {
  const explicit = process.env.APP_SESSION_SECRET?.trim();
  if (explicit) return explicit;
  const accessKey = getAppAccessKey();
  if (accessKey) return accessKey;
  // Discord-only deployments still need a signing key. Prefer APP_SESSION_SECRET;
  // the client secret is high-entropy and server-only, so it is a safe fallback.
  return getDiscordAuthConfig().clientSecret;
}

/**
 * Auth is configured if either the legacy passcode or Discord OAuth is present.
 * Discord-only deployments must still gate private routes.
 */
export function isAuthConfigured(): boolean {
  return Boolean(getAppAccessKey()) || isDiscordAuthConfigured();
}

export function isProductionDeployment(): boolean {
  return process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production';
}

export function isUnauthenticatedLocalAllowed(): boolean {
  return process.env.ALLOW_UNAUTHENTICATED_LOCAL?.trim().toLowerCase() === 'true';
}

export function isSensitiveApiPath(pathname: string): boolean {
  return SENSITIVE_API_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

/**
 * Returns true for unauthenticated read-only market/brief routes:
 * GET/HEAD/OPTIONS on `/`, `/bot`, `/api/market/**`, and `/api/public/**`.
 * Never includes private ledger, settings, import, AI, or evidence endpoints.
 */
export function isPublicReadOnlyRoute(pathname: string, method = 'GET'): boolean {
  if (!SAFE_HTTP_METHODS.has(method.toUpperCase())) {
    return false;
  }
  if (PUBLIC_READONLY_EXACT_PATHS.has(pathname) || pathname.startsWith('/bot/')) {
    return true;
  }
  return PUBLIC_READONLY_API_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

/**
 * Returns true if the server is running in production without APP_ACCESS_KEY
 * configured (and without explicit local opt-out), so sensitive APIs must fail closed.
 */
export function shouldFailClosedProduction(): boolean {
  return !isAuthConfigured() && isProductionDeployment() && !isUnauthenticatedLocalAllowed();
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(input: string): Uint8Array | null {
  if (!input || !/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const padded = input + '='.repeat((4 - (input.length % 4)) % 4);
  const base64 = padded.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function randomNonceHex(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

async function sha256Bytes(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return new Uint8Array(digest);
}

export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

/**
 * Constant-time string comparison via SHA-256 digests so neither content nor length leaks.
 */
export async function verifySecretTimingSafe(
  provided: string | null | undefined,
  expected: string | null | undefined
): Promise<boolean> {
  if (!provided || !expected) return false;
  const [a, b] = await Promise.all([sha256Bytes(provided), sha256Bytes(expected)]);
  return timingSafeEqualBytes(a, b);
}

export async function verifyBearerTokenEdge(
  authHeader: string | null | undefined,
  expectedToken: string | null | undefined
): Promise<boolean> {
  if (!authHeader || !expectedToken) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const provided = match[1].trim();
  if (!provided) return false;
  return verifySecretTimingSafe(provided, expectedToken.trim());
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

async function signHmac(secret: string, payload: string): Promise<Uint8Array> {
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  return new Uint8Array(sig);
}

export async function createSessionToken(
  secret: string = getSessionSecret(),
  nowSec: number = Math.floor(Date.now() / 1000),
  ttlSeconds: number = SESSION_TTL_SECONDS
): Promise<string> {
  if (!secret) {
    throw new Error('Session signing secret is not configured');
  }
  const iat = Math.floor(nowSec);
  const exp = iat + Math.max(60, Math.floor(ttlSeconds));
  const nonce = randomNonceHex(16);
  const payload = `${SESSION_VERSION}.${iat}.${exp}.${nonce}`;
  const sigBytes = await signHmac(secret, payload);
  return `${payload}.${bytesToBase64Url(sigBytes)}`;
}

export async function verifySessionToken(
  token: string | null | undefined,
  secret: string = getSessionSecret(),
  nowSec: number = Math.floor(Date.now() / 1000)
): Promise<boolean> {
  if (!token || !secret) return false;
  const parts = token.split('.');
  if (parts.length !== 5) return false;

  const [version, iatStr, expStr, nonce, sigStr] = parts;
  if (version !== SESSION_VERSION) return false;
  if (!/^\d+$/.test(iatStr) || !/^\d+$/.test(expStr)) return false;
  if (!/^[0-9a-f]{16,64}$/i.test(nonce)) return false;

  const iat = Number(iatStr);
  const exp = Number(expStr);
  if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp)) return false;
  if (exp <= nowSec || iat > nowSec + 60) return false;

  const providedSig = base64UrlToBytes(sigStr);
  if (!providedSig || providedSig.length !== 32) return false;

  const payload = `${version}.${iatStr}.${expStr}.${nonce}`;
  const expectedSig = await signHmac(secret, payload);
  return timingSafeEqualBytes(providedSig, expectedSig);
}

export function buildSessionCookieAttributes(maxAge: number = SESSION_TTL_SECONDS) {
  return {
    name: SESSION_COOKIE_NAME,
    httpOnly: true,
    secure: isProductionDeployment(),
    sameSite: 'lax' as const,
    path: '/',
    maxAge,
  };
}

export function extractCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    if (eq === -1) continue;
    const key = pair.slice(0, eq).trim();
    if (key === name) {
      return pair.slice(eq + 1).trim();
    }
  }
  return null;
}

export function sanitizeNextRedirectPath(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return '/';
  }
  if (trimmed.startsWith('/login') || trimmed.startsWith('/api/')) {
    return '/';
  }
  return trimmed;
}

export interface CsrfCheckRequest {
  method: string;
  headers: Headers;
}

export function verifySameOriginCsrf(
  req: CsrfCheckRequest
): { ok: true } | { ok: false; reason: string } {
  const method = req.method.toUpperCase();
  if (SAFE_HTTP_METHODS.has(method)) {
    return { ok: true };
  }

  const secFetchSite = req.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return { ok: false, reason: `Cross-site request blocked (Sec-Fetch-Site: ${secFetchSite})` };
  }

  const forwardedHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim().toLowerCase();
  const hostHeader = req.headers.get('host')?.split(',')[0]?.trim().toLowerCase();
  const expectedHost = forwardedHost || hostHeader;

  const origin = req.headers.get('origin')?.trim();
  if (origin) {
    if (origin.toLowerCase() === 'null' || !expectedHost) {
      return { ok: false, reason: 'Invalid or missing origin/host for state-changing request' };
    }
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (originHost !== expectedHost) {
        return { ok: false, reason: 'Origin header does not match request host' };
      }
      return { ok: true };
    } catch {
      return { ok: false, reason: 'Malformed Origin header' };
    }
  }

  const referer = req.headers.get('referer')?.trim();
  if (referer) {
    if (!expectedHost) {
      return { ok: false, reason: 'Missing Host header for Referer validation' };
    }
    try {
      const refererHost = new URL(referer).host.toLowerCase();
      if (refererHost !== expectedHost) {
        return { ok: false, reason: 'Referer header does not match request host' };
      }
      return { ok: true };
    } catch {
      return { ok: false, reason: 'Malformed Referer header' };
    }
  }

  // Requests with neither Origin nor Referer (e.g., server-to-server / CLI) are allowed
  // only if Sec-Fetch-Site did not mark them cross-site.
  return { ok: true };
}

export function getClientIp(headers: Headers): string {
  const xff = headers.get('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  return 'unknown';
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxKeys: number;

  constructor(maxKeys = 1000) {
    this.maxKeys = maxKeys;
  }

  check(
    key: string,
    opts: { limit: number; windowMs: number; nowMs?: number }
  ): RateLimitResult {
    const now = opts.nowMs ?? Date.now();
    const cutoff = now - opts.windowMs;

    const existing = this.buckets.get(key) ?? [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length >= opts.limit) {
      const oldest = active[0] ?? now;
      const resetAtMs = oldest + opts.windowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - now) / 1000));
      this.buckets.set(key, active);
      return {
        allowed: false,
        remaining: 0,
        resetAtMs,
        retryAfterSeconds,
      };
    }

    active.push(now);
    this.buckets.delete(key);
    this.buckets.set(key, active);

    if (this.buckets.size > this.maxKeys) {
      for (const [k, stamps] of this.buckets.entries()) {
        if (stamps.every((ts) => ts <= cutoff)) {
          this.buckets.delete(k);
        }
        if (this.buckets.size <= this.maxKeys) break;
      }
      while (this.buckets.size > this.maxKeys) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey === undefined) break;
        this.buckets.delete(oldestKey);
      }
    }

    const resetAtMs = (active[0] ?? now) + opts.windowMs;
    return {
      allowed: true,
      remaining: Math.max(0, opts.limit - active.length),
      resetAtMs,
      retryAfterSeconds: 0,
    };
  }

  clear(): void {
    this.buckets.clear();
  }
}

const globalRateLimiter = new SlidingWindowRateLimiter(1500);

export function checkApiRateLimit(
  namespace: string,
  clientKey: string,
  opts: { limit: number; windowMs: number; nowMs?: number }
): RateLimitResult {
  return globalRateLimiter.check(`${namespace}:${clientKey}`, opts);
}

export function clearApiRateLimits(): void {
  globalRateLimiter.clear();
}

export interface RouteAuthCheckResult {
  ok: true;
  mode: 'session' | 'bearer' | 'local_dev';
}

export type RouteAuthFailure = {
  ok: false;
  status: 401 | 403 | 503;
  error: string;
  message: string;
};

/**
 * Defense-in-depth auth + CSRF guard callable directly inside sensitive API route handlers
 * in addition to Next.js middleware.
 */
export async function enforceSensitiveRouteAuth(
  req: { method: string; headers: Headers },
  options?: { allowTradesBearer?: boolean }
): Promise<RouteAuthCheckResult | RouteAuthFailure> {
  if (options?.allowTradesBearer) {
    const ingestToken = process.env.TRADES_INGEST_TOKEN?.trim();
    if (
      ingestToken &&
      (await verifyBearerTokenEdge(req.headers.get('authorization'), ingestToken))
    ) {
      return { ok: true, mode: 'bearer' };
    }
  }

  if (!isAuthConfigured()) {
    if (shouldFailClosedProduction()) {
      return {
        ok: false,
        status: 503,
        error: 'APP_AUTH_NOT_CONFIGURED',
        message:
          'Set APP_ACCESS_KEY or Discord OAuth (DISCORD_CLIENT_ID + DISCORD_CLIENT_SECRET) before accessing private endpoints in production.',
      };
    }
    const csrf = verifySameOriginCsrf(req);
    if (!csrf.ok) {
      return {
        ok: false,
        status: 403,
        error: 'CSRF_REJECTED',
        message: csrf.reason,
      };
    }
    return { ok: true, mode: 'local_dev' };
  }

  const cookieVal = extractCookieValue(req.headers.get('cookie'), SESSION_COOKIE_NAME);
  const validSession = await verifySessionToken(cookieVal, getSessionSecret());
  if (!validSession) {
    return {
      ok: false,
      status: 401,
      error: 'UNAUTHORIZED',
      message: 'Authentication required. Sign in at /login.',
    };
  }

  const csrf = verifySameOriginCsrf(req);
  if (!csrf.ok) {
    return { ok: false, status: 403, error: 'CSRF_REJECTED', message: csrf.reason };
  }

  return { ok: true, mode: 'session' };
}
