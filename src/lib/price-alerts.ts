import type { MarketItem } from './types.ts';

export type PriceAlertDirection = 'ABOVE' | 'BELOW';

export interface PriceAlert {
  id: string;
  itemId: number;
  itemName: string;
  direction: PriceAlertDirection;
  targetPrice: number;
  createdAt: string;
  triggeredAt: string | null;
}

const PRICE_ALERTS_KEY = 'osrs_ge_price_alerts_v1';
const DISCORD_WEBHOOK_KEY = 'osrs_ge_discord_webhook_v1';
const IGNORED_ITEMS_KEY = 'osrs_ge_ignored_items_v1';

function hasLocalStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export function loadPriceAlerts(): PriceAlert[] {
  if (!hasLocalStorage()) return [];
  try {
    const raw = window.localStorage.getItem(PRICE_ALERTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is PriceAlert =>
        Boolean(entry) &&
        typeof entry === 'object' &&
        typeof entry.id === 'string' &&
        entry.id.trim().length > 0 &&
        typeof entry.itemId === 'number' &&
        Number.isInteger(entry.itemId) &&
        entry.itemId > 0 &&
        typeof entry.itemName === 'string' &&
        (entry.direction === 'ABOVE' || entry.direction === 'BELOW') &&
        typeof entry.targetPrice === 'number' &&
        Number.isFinite(entry.targetPrice) &&
        entry.targetPrice > 0 &&
        typeof entry.createdAt === 'string' &&
        (entry.triggeredAt === null || typeof entry.triggeredAt === 'string')
    );
  } catch {
    return [];
  }
}

export function savePriceAlerts(alerts: PriceAlert[]): void {
  if (!hasLocalStorage()) return;
  try {
    window.localStorage.setItem(PRICE_ALERTS_KEY, JSON.stringify(alerts));
  } catch {
    // ignore storage quota errors
  }
}

export function loadDiscordWebhook(): string {
  if (!hasLocalStorage()) return '';
  try {
    return window.localStorage.getItem(DISCORD_WEBHOOK_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveDiscordWebhook(webhookUrl: string): void {
  if (!hasLocalStorage()) return;
  try {
    const trimmed = webhookUrl.trim();
    if (!trimmed) {
      window.localStorage.removeItem(DISCORD_WEBHOOK_KEY);
    } else {
      window.localStorage.setItem(DISCORD_WEBHOOK_KEY, trimmed);
    }
  } catch {
    // ignore storage quota errors
  }
}

export function loadIgnoredItemIds(): number[] {
  if (!hasLocalStorage()) return [];
  try {
    const raw = window.localStorage.getItem(IGNORED_ITEMS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const unique = new Set<number>();
    for (const id of parsed) {
      if (typeof id === 'number' && Number.isInteger(id) && id > 0) {
        unique.add(id);
      }
    }
    return Array.from(unique);
  } catch {
    return [];
  }
}

export function saveIgnoredItemIds(itemIds: number[]): void {
  if (!hasLocalStorage()) return;
  try {
    const unique = Array.from(
      new Set(itemIds.filter((id) => typeof id === 'number' && Number.isInteger(id) && id > 0))
    );
    window.localStorage.setItem(IGNORED_ITEMS_KEY, JSON.stringify(unique));
  } catch {
    // ignore storage quota errors
  }
}

export function evaluateAlerts(
  alerts: PriceAlert[],
  items: Pick<MarketItem, 'id' | 'buyPrice' | 'sellPrice'>[]
): PriceAlert[] {
  const byId = new Map<number, Pick<MarketItem, 'id' | 'buyPrice' | 'sellPrice'>>();
  for (const item of items) {
    byId.set(item.id, item);
  }

  const triggered: PriceAlert[] = [];
  for (const alert of alerts) {
    if (alert.triggeredAt !== null) continue;
    const item = byId.get(alert.itemId);
    if (!item) continue;

    if (alert.direction === 'BELOW' && item.buyPrice > 0 && item.buyPrice <= alert.targetPrice) {
      triggered.push(alert);
    } else if (
      alert.direction === 'ABOVE' &&
      item.sellPrice > 0 &&
      item.sellPrice >= alert.targetPrice
    ) {
      triggered.push(alert);
    }
  }

  return triggered;
}

export async function sendDiscordAlert(webhookUrl: string, message: string): Promise<boolean> {
  const trimmed = webhookUrl.trim();
  if (!trimmed) return false;
  try {
    const res = await fetch(trimmed, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: message }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
