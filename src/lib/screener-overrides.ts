import type { FilterSpec } from './filter-engine.ts';

/**
 * User-editable screener overrides ("overlay + settle defaults").
 *
 * Every named screener ships a hardcoded {@link FilterSpec}. This module lets a
 * user reveal and edit those thresholds from the site, persisting one override
 * layer per screener, then merges the overrides on top of the shipped spec so
 * the original preset stays a recoverable default.
 */

/** All FilterSpec numeric keys a user may override. */
export type EditableSpecKey =
  | 'minBuyPrice'
  | 'maxBuyPrice'
  | 'minNetMargin'
  | 'minRoiPct'
  | 'maxRoiPct'
  | 'minSpreadPct'
  | 'maxSpreadPct'
  | 'minVolume1h'
  | 'minVolume24h'
  | 'maxVolume24h'
  | 'minVolumeRatio'
  | 'minPotential4hProfit'
  | 'minBuyLimit'
  | 'minScore'
  | 'maxAbsChange24hPct'
  | 'minChange24hPct'
  | 'maxChange24hPct'
  | 'maxBuyVsAvgMid24h'
  | 'maxBuyVsAvgLow24h'
  | 'minSellVsAvgHigh24h'
  | 'maxTradeAgeSeconds'
  | 'minAlchProfitPerLimit';

export type EditableBoolKey = 'requireAlchProfit' | 'taxExemptOnly';

export type OverrideValue = number | boolean | null;

/**
 * A `null` override means "remove this shipped bound" (unbounded), which is
 * meaningful for numeric keys; booleans are never null.
 */

/** Persisted, per-screener override layer. Only edited keys are stored. */
export type ScreenerOverrides = Partial<
  Record<EditableSpecKey | EditableBoolKey, OverrideValue>
>;

export type OverrideStore = Record<string, ScreenerOverrides>;

export type FieldFormat = 'gp' | 'number' | 'percent' | 'ratio' | 'seconds' | 'boolean';

export interface SpecFieldMeta {
  key: EditableSpecKey | EditableBoolKey;
  label: string;
  format: FieldFormat;
  hint: string;
}

/**
 * The editable field catalog. Order matters — it is the editor's layout order,
 * grouped roughly by concern (capital, profit, volume, risk, price action, alch).
 */
export const SPEC_FIELD_META: readonly SpecFieldMeta[] = [
  { key: 'minBuyPrice', label: 'Min Buy', format: 'gp', hint: 'Minimum buy (limit) price per item' },
  { key: 'maxBuyPrice', label: 'Max Buy', format: 'gp', hint: 'Maximum buy price per item' },
  { key: 'minNetMargin', label: 'Min Net Margin', format: 'gp', hint: 'Minimum post-tax GP margin per unit' },
  { key: 'minRoiPct', label: 'Min ROI', format: 'percent', hint: 'Minimum post-tax ROI' },
  { key: 'maxRoiPct', label: 'Max ROI', format: 'percent', hint: 'Cap on ROI to exclude stale spikes' },
  { key: 'minSpreadPct', label: 'Min Spread', format: 'percent', hint: 'Minimum raw price spread' },
  { key: 'maxSpreadPct', label: 'Max Spread', format: 'percent', hint: 'Maximum raw price spread' },
  { key: 'minVolume1h', label: 'Min 1h Vol', format: 'number', hint: 'Minimum traded volume in the last hour' },
  { key: 'minVolume24h', label: 'Min 24h Vol', format: 'number', hint: 'Minimum traded volume in 24h' },
  { key: 'maxVolume24h', label: 'Max 24h Vol', format: 'number', hint: 'Cap on 24h volume (patient/illiquid lists)' },
  { key: 'minVolumeRatio', label: 'Min Vol Ratio', format: 'ratio', hint: '1h volume vs 24h hourly pace (1 = on pace)' },
  { key: 'minPotential4hProfit', label: 'Min 4h Profit', format: 'gp', hint: 'Minimum 4h buy-limit profit potential' },
  { key: 'minBuyLimit', label: 'Min Buy Limit', format: 'number', hint: 'Minimum GE 4h buy limit size' },
  { key: 'minScore', label: 'Min Score', format: 'number', hint: 'Minimum composite flip score (0-100)' },
  { key: 'maxAbsChange24hPct', label: 'Max |24h Chg|', format: 'percent', hint: 'Cap absolute 24h change (stability)' },
  { key: 'minChange24hPct', label: 'Min 24h Chg', format: 'percent', hint: 'Minimum 24h change (momentum up)' },
  { key: 'maxChange24hPct', label: 'Max 24h Chg', format: 'percent', hint: 'Maximum 24h change (dumps)' },
  { key: 'maxBuyVsAvgMid24h', label: 'Buy vs 24h Mid', format: 'ratio', hint: 'Buy price as fraction of 24h avg mid (1 = at mid)' },
  { key: 'maxBuyVsAvgLow24h', label: 'Buy vs 24h Low', format: 'ratio', hint: 'Buy price as fraction of 24h avg low' },
  { key: 'minSellVsAvgHigh24h', label: 'Sell vs 24h High', format: 'ratio', hint: 'Sell price as fraction of 24h avg high' },
  { key: 'maxTradeAgeSeconds', label: 'Max Trade Age', format: 'seconds', hint: 'Most-recent trade must be within this age' },
  { key: 'minAlchProfitPerLimit', label: 'Min Alch/Limit', format: 'gp', hint: 'Minimum High Alchemy profit per 4h limit' },
  { key: 'requireAlchProfit', label: 'Alch Profitable', format: 'boolean', hint: 'Require positive High Alchemy profit per cast' },
  { key: 'taxExemptOnly', label: 'Tax Exempt Only', format: 'boolean', hint: 'Only GE tax-exempt items' },
];

const NUMERIC_KEYS = new Set<EditableSpecKey>(
  SPEC_FIELD_META.filter((f) => f.format !== 'boolean').map((f) => f.key as EditableSpecKey)
);
const BOOL_KEYS = new Set<EditableBoolKey>(['requireAlchProfit', 'taxExemptOnly']);

export function isNumericSpecKey(key: string): key is EditableSpecKey {
  return NUMERIC_KEYS.has(key as EditableSpecKey);
}

export function isBoolSpecKey(key: string): key is EditableBoolKey {
  return BOOL_KEYS.has(key as EditableBoolKey);
}

/**
 * Merges a screener's shipped spec with a user override layer. Only valid,
 * typed keys in the override are applied; anything else is ignored so a corrupt
 * stored layer can't break the screener.
 */
export function applySpecOverrides(base: FilterSpec | undefined, overrides: ScreenerOverrides | undefined): FilterSpec {
  const merged: FilterSpec = { ...(base ?? {}) };
  if (!overrides) return merged;
  for (const [key, value] of Object.entries(overrides)) {
    if (isNumericSpecKey(key)) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        merged[key] = value;
      } else if (value === null) {
        // Explicit "no bound" clears the shipped threshold.
        merged[key] = null;
      }
    } else if (isBoolSpecKey(key)) {
      if (typeof value === 'boolean') merged[key] = value;
    }
  }
  return merged;
}

/** Returns the current effective value of a spec key (override wins over base). */
export function effectiveSpecValue(
  key: EditableSpecKey | EditableBoolKey,
  base: FilterSpec | undefined,
  overrides: ScreenerOverrides | undefined
): OverrideValue | undefined {
  if (overrides && key in overrides) {
    const v = overrides[key];
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (v === null) return undefined; // bound removed
  }
  return base ? (base[key as keyof FilterSpec] as OverrideValue | undefined) : undefined;
}

/** True when the key differs from the shipped default (i.e. user overrode it). */
export function isOverridden(
  key: EditableSpecKey | EditableBoolKey,
  base: FilterSpec | undefined,
  overrides: ScreenerOverrides | undefined
): boolean {
  if (!overrides || !(key in overrides)) return false;
  const shipped = base ? (base[key as keyof FilterSpec] as OverrideValue | undefined) : undefined;
  const current = overrides[key];
  return current !== shipped;
}

/** Count of keys the user has actively overridden for a screener. */
export function countOverrides(screenerId: string, store: OverrideStore): number {
  const layer = store[screenerId];
  return layer ? Object.keys(layer).length : 0;
}

/**
 * Sanitizes a raw parsed override store from localStorage: keeps only known
 * keys with correctly-typed values. Returns an empty store on any malformed
 * shape rather than throwing.
 */
export function normalizeOverrideStore(raw: unknown): OverrideStore {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: OverrideStore = {};
  for (const [screenerId, layer] of Object.entries(raw as Record<string, unknown>)) {
    if (!layer || typeof layer !== 'object' || Array.isArray(layer)) continue;
    const clean: ScreenerOverrides = {};
    for (const [key, value] of Object.entries(layer as Record<string, unknown>)) {
      if (isNumericSpecKey(key)) {
        if (typeof value === 'number' && Number.isFinite(value)) clean[key] = value;
        else if (value === null) clean[key] = null;
      } else if (isBoolSpecKey(key) && typeof value === 'boolean') {
        clean[key] = value;
      }
    }
    if (Object.keys(clean).length > 0) out[screenerId] = clean;
  }
  return out;
}

export const SCREENER_OVERRIDES_STORAGE_KEY = 'osrs_ge_screener_overrides_v1';
