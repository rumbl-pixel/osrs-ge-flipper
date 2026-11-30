export const RUNELITE_BRIDGE_PORT_KEY = 'osrs_ge_runelite_bridge_port_v1';
export const DEFAULT_RUNELITE_BRIDGE_PORT = 8477;

export interface RuneLiteBridgeHealth {
  ok: boolean;
  plugin?: string;
  rsn?: string;
  queuedCount?: number;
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

export async function checkRuneLiteBridgeHealth(
  port = getSavedBridgePort()
): Promise<RuneLiteBridgeHealth> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      method: 'GET',
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return { ok: false };
    const json = (await res.json()) as RuneLiteBridgeHealth;
    return {
      ok: Boolean(json?.ok),
      plugin: json?.plugin,
      rsn: json?.rsn,
      queuedCount: json?.queuedCount,
    };
  } catch {
    return { ok: false };
  }
}

export async function sendFlipToRuneLite(
  payload: SendFlipPayload,
  port = getSavedBridgePort()
): Promise<SendFlipResult> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(`http://127.0.0.1:${port}/queue-flip`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemId: payload.itemId,
        itemName: payload.itemName,
        buyPrice: Math.max(0, Math.round(payload.buyPrice)),
        sellPrice: Math.max(0, Math.round(payload.sellPrice)),
        quantity: Math.max(1, Math.round(payload.quantity)),
        side: payload.side ?? 'buy',
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    const json = (await res.json()) as SendFlipResult;
    if (!res.ok || !json.ok) {
      return { ok: false, error: json?.error ?? `HTTP ${res.status}` };
    }
    return { ok: true, queuedCount: json.queuedCount };
  } catch {
    return {
      ok: false,
      error: `RuneLite plugin offline on 127.0.0.1:${port}`,
    };
  }
}
