export interface WikiMappingItem {
  id: number;
  name: string;
  members?: boolean;
  limit?: number;
  highalch?: number;
  icon?: string;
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

export type WikiLatestMap = Record<string, WikiLatestEntry | undefined>;
export type WikiAggregateMap = Record<string, WikiAggregateEntry | undefined>;

export interface ItemCatalogRow {
  item_id: number;
  name: string;
  members: boolean;
  buy_limit: number | null;
  high_alch: number | null;
  icon: string | null;
  updated_at: string;
}

export interface PriceSnapshotRow {
  captured_at: string;
  item_id: number;
  latest_high: number | null;
  latest_low: number | null;
  latest_high_time: number | null;
  latest_low_time: number | null;
  avg_high_5m: number | null;
  avg_low_5m: number | null;
  vol_high_5m: number;
  vol_low_5m: number;
  avg_high_1h: number | null;
  avg_low_1h: number | null;
  vol_high_1h: number;
  vol_low_1h: number;
}

export function roundToMinuteIso(date: Date = new Date()): string {
  const d = new Date(date.getTime());
  d.setUTCSeconds(0, 0);
  return d.toISOString();
}

function toPosIntOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null;
}

function toNonNegInt(v: unknown): number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
}

export interface BuildWikiSnapshotInput {
  mapping: readonly WikiMappingItem[];
  latest: WikiLatestMap;
  fiveMin: WikiAggregateMap;
  oneHour: WikiAggregateMap;
  capturedAt?: Date;
  minVol1h?: number;
  minVol5m?: number;
}

export interface BuildWikiSnapshotResult {
  capturedAtIso: string;
  catalogRows: ItemCatalogRow[];
  snapshotRows: PriceSnapshotRow[];
}

/**
 * Joins OSRS Wiki /mapping, /latest, /5m, and /1h responses into compact
 * `item_catalog` and `price_snapshots` rows, filtering out dead/illiquid items
 * to preserve Supabase free-tier storage.
 */
export function buildWikiSnapshotRows(
  input: BuildWikiSnapshotInput
): BuildWikiSnapshotResult {
  const capturedAtIso = roundToMinuteIso(input.capturedAt ?? new Date());
  const minVol1h = input.minVol1h ?? 10;
  const minVol5m = input.minVol5m ?? 2;

  const catalogRows: ItemCatalogRow[] = [];
  const snapshotRows: PriceSnapshotRow[] = [];

  for (const item of input.mapping) {
    if (!Number.isInteger(item.id) || item.id <= 0 || !item.name?.trim()) {
      continue;
    }

    const key = String(item.id);
    const lat = input.latest[key];
    if (!lat) continue;

    const latestHigh = toPosIntOrNull(lat.high);
    const latestLow = toPosIntOrNull(lat.low);
    if (latestHigh === null || latestLow === null) {
      continue;
    }

    const m5 = input.fiveMin[key];
    const h1 = input.oneHour[key];

    const volHigh5m = toNonNegInt(m5?.highPriceVolume);
    const volLow5m = toNonNegInt(m5?.lowPriceVolume);
    const volHigh1h = toNonNegInt(h1?.highPriceVolume);
    const volLow1h = toNonNegInt(h1?.lowPriceVolume);

    const total5m = volHigh5m + volLow5m;
    const total1h = volHigh1h + volLow1h;

    if (total1h < minVol1h && total5m < minVol5m) {
      continue;
    }

    catalogRows.push({
      item_id: item.id,
      name: item.name.trim(),
      members: Boolean(item.members),
      buy_limit: toPosIntOrNull(item.limit),
      high_alch: toPosIntOrNull(item.highalch),
      icon: typeof item.icon === 'string' && item.icon.trim() ? item.icon.trim() : null,
      updated_at: capturedAtIso,
    });

    snapshotRows.push({
      captured_at: capturedAtIso,
      item_id: item.id,
      latest_high: latestHigh,
      latest_low: latestLow,
      latest_high_time: toPosIntOrNull(lat.highTime),
      latest_low_time: toPosIntOrNull(lat.lowTime),
      avg_high_5m: toPosIntOrNull(m5?.avgHighPrice),
      avg_low_5m: toPosIntOrNull(m5?.avgLowPrice),
      vol_high_5m: volHigh5m,
      vol_low_5m: volLow5m,
      avg_high_1h: toPosIntOrNull(h1?.avgHighPrice),
      avg_low_1h: toPosIntOrNull(h1?.avgLowPrice),
      vol_high_1h: volHigh1h,
      vol_low_1h: volLow1h,
    });
  }

  return { capturedAtIso, catalogRows, snapshotRows };
}
