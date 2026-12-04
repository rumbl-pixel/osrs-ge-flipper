import {
  calculateFlipScore,
  calculateGeTaxPerItem,
} from './ge-math.ts';
import type {
  MarketItem,
  MarketSnapshotResponse,
  TimeseriesPoint,
  TimeseriesTimestep,
} from './types.ts';

const WIKI_API_BASE = 'https://prices.runescape.wiki/api/v1/osrs';
const WIKI_USER_AGENT = 'osrs-ge-flipper-personal/0.1 (personal flipping tracker)';
const WIKI_FETCH_TIMEOUT_MS = 15_000;
/** Default Nature rune price used for High Alchemy profitability screens. */
const NATURE_RUNE_PRICE = 100;

export interface WikiMappingEntry {
  id: number;
  name: string;
  members: boolean;
  limit?: number;
  highalch?: number;
  icon: string;
}

export interface WikiLatestEntry {
  high: number | null;
  highTime: number | null;
  low: number | null;
  lowTime: number | null;
}

export interface WikiAggregateEntry {
  avgHighPrice: number | null;
  highPriceVolume: number;
  avgLowPrice: number | null;
  lowPriceVolume: number;
}

interface WikiLatestResponse {
  data: Record<string, WikiLatestEntry>;
}

interface WikiAggregateResponse {
  data: Record<string, WikiAggregateEntry>;
}

interface WikiTimeseriesResponse {
  data: TimeseriesPoint[];
}

async function fetchWikiJson<T>(path: string, revalidateSeconds: number): Promise<T> {
  const res = await fetch(`${WIKI_API_BASE}${path}`, {
    headers: {
      'User-Agent': WIKI_USER_AGENT,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(WIKI_FETCH_TIMEOUT_MS),
    next: { revalidate: revalidateSeconds },
  });

  if (!res.ok) {
    throw new Error(`OSRS Wiki API error ${res.status} on ${path}`);
  }
  return (await res.json()) as T;
}

export function buildMarketSnapshot(params: {
  mapping: readonly WikiMappingEntry[];
  latestMap: Record<string, WikiLatestEntry | undefined>;
  hourMap: Record<string, WikiAggregateEntry | undefined>;
  dayMap: Record<string, WikiAggregateEntry | undefined>;
  updatedAt?: string;
}): MarketSnapshotResponse {
  const { mapping, latestMap, hourMap, dayMap, updatedAt = new Date().toISOString() } = params;
  const items: MarketItem[] = [];

  for (const entry of mapping) {
    if (!Number.isInteger(entry.id) || entry.id <= 0 || typeof entry.name !== 'string' || !entry.name.trim()) {
      continue;
    }

    const key = String(entry.id);
    const latest = latestMap[key];
    if (!latest) continue;

    const sellPrice = latest.high; // insta-buy price = target sell offer
    const buyPrice = latest.low; // insta-sell price = target buy offer

    if (
      typeof sellPrice !== 'number' ||
      typeof buyPrice !== 'number' ||
      !Number.isFinite(sellPrice) ||
      !Number.isFinite(buyPrice) ||
      sellPrice <= 0 ||
      buyPrice <= 0
    ) {
      continue;
    }

    const hourStats = hourMap[key];
    const dayStats = dayMap[key];

    const volume1h = hourStats
      ? Math.max(0, Number.isFinite(hourStats.highPriceVolume) ? hourStats.highPriceVolume : 0) +
        Math.max(0, Number.isFinite(hourStats.lowPriceVolume) ? hourStats.lowPriceVolume : 0)
      : 0;
    const volume24h = dayStats
      ? Math.max(0, Number.isFinite(dayStats.highPriceVolume) ? dayStats.highPriceVolume : 0) +
        Math.max(0, Number.isFinite(dayStats.lowPriceVolume) ? dayStats.lowPriceVolume : 0)
      : 0;

    if (volume24h <= 0) {
      continue;
    }

    // Pass entry.id so all 47 tax-exempt items (e.g. Old school bond 13190) incur 0 tax
    const tax = calculateGeTaxPerItem(sellPrice, entry.id);
    const netMargin = sellPrice - tax - buyPrice;
    const roiPct = buyPrice > 0 ? (netMargin / buyPrice) * 100 : 0;
    const buyLimit =
      typeof entry.limit === 'number' && Number.isFinite(entry.limit) && entry.limit > 0
        ? Math.floor(entry.limit)
        : null;
    const rawPotential4h = buyLimit !== null ? netMargin * buyLimit : null;
    const potential4hProfit =
      rawPotential4h !== null && Number.isFinite(rawPotential4h) ? rawPotential4h : null;

    const avgHigh24h =
      typeof dayStats?.avgHighPrice === 'number' && Number.isFinite(dayStats.avgHighPrice)
        ? dayStats.avgHighPrice
        : null;
    const avgLow24h =
      typeof dayStats?.avgLowPrice === 'number' && Number.isFinite(dayStats.avgLowPrice)
        ? dayStats.avgLowPrice
        : null;

    let change24hGp: number | null = null;
    let change24hPct: number | null = null;
    if (avgHigh24h && avgLow24h && avgHigh24h > 0 && avgLow24h > 0) {
      const currentMid = (sellPrice + buyPrice) / 2;
      const avgMid24h = (avgHigh24h + avgLow24h) / 2;
      if (avgMid24h > 0) {
        change24hGp = Math.round(currentMid - avgMid24h);
        change24hPct = ((currentMid - avgMid24h) / avgMid24h) * 100;
      }
    }

    const { score, tier } = calculateFlipScore({
      netMargin,
      roiPct,
      volume1h,
      volume24h,
      buyLimit,
      buyPrice,
    });

    const highAlch =
      typeof entry.highalch === 'number' && Number.isFinite(entry.highalch) && entry.highalch > 0
        ? Math.floor(entry.highalch)
        : null;
    const lowAlch = highAlch !== null ? Math.floor(highAlch / 2) : null;
    // Net high-alch profit per cast after the buy price and Nature rune (~100 GP).
    const alchProfit = highAlch !== null ? highAlch - buyPrice - NATURE_RUNE_PRICE : null;
    const alchProfitPerLimit =
      alchProfit !== null && buyLimit !== null ? alchProfit * buyLimit : null;
    const alchRoiPct =
      alchProfit !== null && buyPrice + NATURE_RUNE_PRICE > 0
        ? (alchProfit / (buyPrice + NATURE_RUNE_PRICE)) * 100
        : null;

    items.push({
      id: entry.id,
      name: entry.name.trim(),
      icon: typeof entry.icon === 'string' ? entry.icon : '',
      members: Boolean(entry.members),
      buyLimit,
      highAlch,
      lowAlch,
      buyPrice,
      sellPrice,
      highTime: latest.highTime ?? null,
      lowTime: latest.lowTime ?? null,
      sellTime: typeof latest.lowTime === 'number' ? latest.lowTime : null,
      tax,
      netMargin,
      roiPct,
      volume1h,
      volume24h,
      avgHigh24h,
      avgLow24h,
      change24hGp,
      change24hPct,
      potential4hProfit,
      score,
      tier,
      alchProfit,
      alchProfitPerLimit,
      alchRoiPct,
    });
  }

  // Default order: highest flip score first
  items.sort((a, b) => b.score - a.score || b.volume1h - a.volume1h);

  const liquidMovers = items.filter(
    (item) => item.change24hPct !== null && item.volume24h >= 50 && item.buyPrice >= 1000
  );

  const topGainers = [...liquidMovers]
    .filter((item) => (item.change24hPct ?? 0) > 0)
    .sort((a, b) => (b.change24hPct ?? 0) - (a.change24hPct ?? 0))
    .slice(0, 5);

  const topLosers = [...liquidMovers]
    .filter((item) => (item.change24hPct ?? 0) < 0)
    .sort((a, b) => (a.change24hPct ?? 0) - (b.change24hPct ?? 0))
    .slice(0, 5);

  const topPicks = items.filter((item) => item.netMargin > 0).slice(0, 5);

  return {
    updatedAt,
    totalItems: items.length,
    items,
    topGainers,
    topLosers,
    topPicks,
  };
}

export async function fetchMarketSnapshot(): Promise<MarketSnapshotResponse> {
  const [mapping, latestRes, hourRes, dayRes] = await Promise.all([
    fetchWikiJson<WikiMappingEntry[]>('/mapping', 86400),
    fetchWikiJson<WikiLatestResponse>('/latest', 30),
    fetchWikiJson<WikiAggregateResponse>('/1h', 60),
    fetchWikiJson<WikiAggregateResponse>('/24h', 300),
  ]);

  return buildMarketSnapshot({
    mapping: Array.isArray(mapping) ? mapping : [],
    latestMap: latestRes.data ?? {},
    hourMap: hourRes.data ?? {},
    dayMap: dayRes.data ?? {},
  });
}

export async function fetchItemTimeseries(
  itemId: number,
  timestep: TimeseriesTimestep
): Promise<TimeseriesPoint[]> {
  const res = await fetchWikiJson<WikiTimeseriesResponse>(
    `/timeseries?timestep=${timestep}&id=${itemId}`,
    timestep === '5m' ? 60 : 300
  );

  const rawPoints = Array.isArray(res.data) ? res.data : [];

  // Sort strictly ascending and deduplicate timestamps for lightweight-charts safety
  const deduped = new Map<number, TimeseriesPoint>();
  for (const pt of rawPoints) {
    if (typeof pt.timestamp === 'number' && Number.isFinite(pt.timestamp)) {
      deduped.set(pt.timestamp, pt);
    }
  }

  return Array.from(deduped.values()).sort((a, b) => a.timestamp - b.timestamp);
}
