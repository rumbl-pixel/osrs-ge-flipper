export const RUNELITE_BRIDGE_PORT_KEY = 'osrs_ge_runelite_bridge_port_v1';
export const RUNELITE_BRIDGE_TOKEN_KEY = 'osrs_ge_runelite_bridge_token_v1';
export const DEFAULT_RUNELITE_BRIDGE_PORT = 8477;

export interface RuneLiteBridgeHealth {
  ok: boolean;
  plugin?: string;
  rsn?: string;
  queuedCount?: number;
  status?: number;
  error?: string;
}

export interface SendFlipPayload {
  itemId: number;
  itemName: string;
  buyPrice: number;
  sellPrice: number;
  quantity: number;
  side?: 'buy' | 'sell';
}

export interface SendFlipResult {
  ok: boolean;
  queuedCount?: number;
  status?: number;
  error?: string;
}

export function getSavedBridgePort(): number {
  if (typeof window === 'undefined') return DEFAULT_RUNELITE_BRIDGE_PORT;
  try {
    const raw = window.localStorage.getItem(RUNELITE_BRIDGE_PORT_KEY);
    const parsed = raw ? Number(raw) : NaN;
    if (Number.isInteger(parsed) && parsed >= 1024 && parsed <= 65535) {
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_RUNELITE_BRIDGE_PORT;
}

export function saveBridgePort(port: number): void {
  if (typeof window === 'undefined') return;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return;
  try {
    window.localStorage.setItem(RUNELITE_BRIDGE_PORT_KEY, String(port));
  } catch {
    // ignore storage errors
  }
}

export function loadBridgeToken(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(RUNELITE_BRIDGE_TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveBridgeToken(token: string): void {
  if (typeof window === 'undefined') return;
  try {
    const trimmed = token.trim();
    if (!trimmed) {
      window.localStorage.removeItem(RUNELITE_BRIDGE_TOKEN_KEY);
    } else {
      window.localStorage.setItem(RUNELITE_BRIDGE_TOKEN_KEY, trimmed);
    }
  } catch {
    // ignore storage errors
  }
}

function getCurrentOrigin(): string {
  if (typeof window === 'undefined' || !window.location?.origin) return '';
  return window.location.origin;
}

function isHttpsPage(): boolean {
  return typeof window !== 'undefined' && window.location?.protocol === 'https:';
}

function isSafariBrowser(): boolean {
  if (typeof navigator === 'undefined' || !navigator.userAgent) return false;
  return /^((?!chrome|chromium|crios|edg|fxios|android).)*safari/i.test(navigator.userAgent);
}

function buildBridgeHeaders(token: string, includeJsonContentType: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  const trimmedToken = token.trim();
  if (trimmedToken) {
    headers['X-GE-Terminal-Token'] = trimmedToken;
  }
  return headers;
}

export function classifyBridgeHttpError(status: number, serverError?: string): string {
  if (status === 401) {
    return 'Invalid bridge token (401) — verify the Bridge Token in Settings matches your RuneLite plugin.';
  }
  if (status === 403) {
    const origin = getCurrentOrigin();
    return origin
      ? `Origin not allowlisted (403) — add "${origin}" to Allowed Origins in the RuneLite plugin settings.`
      : 'Origin not allowlisted (403) — add this site origin to Allowed Origins in the RuneLite plugin settings.';
  }
  if (status === 413) {
    return 'Request rejected by RuneLite bridge (413 Payload Too Large).';
  }
  return serverError?.trim() || `RuneLite bridge returned HTTP ${status}`;
}

export function classifyBridgeNetworkError(port: number, aborted: boolean): string {
  if (isHttpsPage() && isSafariBrowser()) {
    return 'Safari blocks HTTPS -> http://127.0.0.1 loopback requests (Mixed Content). Use Chrome/Edge/Firefox or run GE Terminal on http://localhost:3000.';
  }
  if (aborted) {
    return `Timed out reaching RuneLite bridge on 127.0.0.1:${port}. Ensure Local Bridge is enabled in RuneLite.`;
  }
  if (isHttpsPage()) {
    const origin = getCurrentOrigin();
    return `Cannot reach RuneLite bridge on 127.0.0.1:${port}. Enable Local Bridge in RuneLite, allow Local Network Access if prompted, and add "${origin}" to Allowed Origins.`;
  }
  return `RuneLite plugin offline on 127.0.0.1:${port}. Enable Local Bridge in RuneLite settings.`;
}

async function parseJsonSafe<T>(res: Response): Promise<T | null> {
  try {
    const text = await res.text();
    if (!text.trim()) return null;
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export async function checkRuneLiteBridgeHealth(
  port = getSavedBridgePort(),
  token = loadBridgeToken()
): Promise<RuneLiteBridgeHealth> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return { ok: false, error: 'Bridge port must be an integer between 1024 and 65535.' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      method: 'GET',
      headers: buildBridgeHeaders(token, false),
      signal: controller.signal,
    });
    const json = await parseJsonSafe<RuneLiteBridgeHealth>(res);
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: classifyBridgeHttpError(res.status, json?.error),
      };
    }
    if (!json || !json.ok) {
      return {
        ok: false,
        status: res.status,
        error: json?.error ?? `Unexpected non-bridge response from 127.0.0.1:${port}`,
      };
    }
    return {
      ok: true,
      plugin: json.plugin,
      rsn: json.rsn,
      queuedCount: json.queuedCount,
      status: res.status,
    };
  } catch {
    return {
      ok: false,
      error: classifyBridgeNetworkError(port, controller.signal.aborted),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function sendFlipToRuneLite(
  payload: SendFlipPayload,
  port = getSavedBridgePort(),
  token = loadBridgeToken()
): Promise<SendFlipResult> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return { ok: false, error: 'Bridge port must be an integer between 1024 and 65535.' };
  }
  if (
    !Number.isInteger(payload.itemId) ||
    payload.itemId <= 0 ||
    !payload.itemName?.trim() ||
    !Number.isFinite(payload.buyPrice) ||
    !Number.isFinite(payload.sellPrice) ||
    !Number.isFinite(payload.quantity) ||
    payload.buyPrice < 0 ||
    payload.sellPrice < 0 ||
    payload.quantity < 1 ||
    payload.buyPrice > Number.MAX_SAFE_INTEGER ||
    payload.sellPrice > Number.MAX_SAFE_INTEGER ||
    payload.quantity > Number.MAX_SAFE_INTEGER
  ) {
    return { ok: false, error: 'Invalid flip price, quantity, or item data.' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/queue-flip`, {
      method: 'POST',
      headers: buildBridgeHeaders(token, true),
      body: JSON.stringify({
        itemId: payload.itemId,
        itemName: payload.itemName.trim().slice(0, 128),
        buyPrice: Math.max(0, Math.round(payload.buyPrice)),
        sellPrice: Math.max(0, Math.round(payload.sellPrice)),
        quantity: Math.max(1, Math.round(payload.quantity)),
        side: payload.side ?? 'buy',
      }),
      signal: controller.signal,
    });
    const json = await parseJsonSafe<SendFlipResult>(res);
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: classifyBridgeHttpError(res.status, json?.error),
      };
    }
    if (!json || !json.ok) {
      return {
        ok: false,
        status: res.status,
        error: json?.error ?? `Unexpected response from 127.0.0.1:${port}`,
      };
    }
    return { ok: true, queuedCount: json.queuedCount, status: res.status };
  } catch {
    return {
      ok: false,
      error: classifyBridgeNetworkError(port, controller.signal.aborted),
    };
  } finally {
    clearTimeout(timer);
  }
}
