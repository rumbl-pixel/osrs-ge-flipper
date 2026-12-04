import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SPEC_FIELD_META,
  applySpecOverrides,
  countOverrides,
  effectiveSpecValue,
  isOverridden,
  normalizeOverrideStore,
  type OverrideStore,
  type ScreenerOverrides,
} from './screener-overrides.ts';
import { matchesWikiList } from './wiki-lists.ts';
import type { MarketItem } from './types.ts';

function item(overrides: Partial<MarketItem> = {}): MarketItem {
  return {
    id: 1,
    name: 'Test',
    icon: '',
    members: true,
    buyLimit: 10_000,
    highAlch: null,
    buyPrice: 10_000,
    sellPrice: 10_400,
    highTime: null,
    lowTime: null,
    tax: 0,
    netMargin: 300,
    roiPct: 3,
    volume1h: 500,
    volume24h: 12_000,
    avgHigh24h: null,
    avgLow24h: null,
    change24hGp: null,
    change24hPct: 1,
    potential4hProfit: 1_000_000,
    score: 70,
    tier: 'Strong',
    ...overrides,
  };
}

test('applySpecOverrides merges typed numeric and boolean overrides onto the base spec', () => {
  const base = { minRoiPct: 2, minVolume1h: 100, requireAlchProfit: true };
  const merged = applySpecOverrides(base, { minRoiPct: 5, maxChange24hPct: -3, taxExemptOnly: true });
  assert.equal(merged.minRoiPct, 5);
  assert.equal(merged.minVolume1h, 100); // untouched
  assert.equal(merged.requireAlchProfit, true);
  assert.equal(merged.taxExemptOnly, true);
  assert.equal(merged.maxChange24hPct, -3);
});

test('applySpecOverrides ignores invalid types and unknown keys', () => {
  const base = { minRoiPct: 2 };
  const merged = applySpecOverrides(base, {
    minRoiPct: Number.NaN, // invalid -> ignored
    taxExemptOnly: 'yes' as never, // wrong type -> ignored
    bogusKey: 42, // unknown -> ignored
  } as ScreenerOverrides);
  assert.equal(merged.minRoiPct, 2);
  assert.equal(merged.taxExemptOnly, undefined);
  assert.equal((merged as Record<string, unknown>).bogusKey, undefined);
});

test('effectiveSpecValue prefers override then base, and isOverridden detects real changes', () => {
  const base = { minRoiPct: 2, minSpreadPct: 1 };
  assert.equal(effectiveSpecValue('minRoiPct', base, undefined), 2);
  assert.equal(effectiveSpecValue('minRoiPct', base, { minRoiPct: 4 }), 4);
  assert.equal(isOverridden('minRoiPct', base, { minRoiPct: 4 }), true);
  assert.equal(isOverridden('minRoiPct', base, { minRoiPct: 2 }), false); // same as shipped
  assert.equal(isOverridden('minSpreadPct', base, {}), false);
});

test('normalizeOverrideStore drops malformed layers/values', () => {
  const raw = {
    starter_flips: { minRoiPct: 4, requireAlchProfit: true, bad: 'x', minVolume1h: Number.NaN },
    high_margin: 'nope',
    price_dip: { minChange24hPct: -5 },
    _junk: { minScore: 40 },
  };
  const clean = normalizeOverrideStore(raw);
  assert.deepEqual(clean.starter_flips, { minRoiPct: 4, requireAlchProfit: true });
  assert.equal(clean.high_margin, undefined);
  assert.deepEqual(clean.price_dip, { minChange24hPct: -5 });
  assert.deepEqual(clean._junk, { minScore: 40 });
  assert.deepEqual(normalizeOverrideStore(null), {});
  assert.deepEqual(normalizeOverrideStore([1, 2]), {});
});

test('countOverrides counts persisted keys per screener', () => {
  const store: OverrideStore = {
    starter_flips: { minRoiPct: 4, maxBuyPrice: 1_000_000 },
  };
  assert.equal(countOverrides('starter_flips', store), 2);
  assert.equal(countOverrides('high_margin', store), 0);
});

test('every SPEC_FIELD_META key is a real FilterSpec member', () => {
  const sample: Record<string, true> = {
    minBuyPrice: true, maxBuyPrice: true, minNetMargin: true, minRoiPct: true, maxRoiPct: true,
    minSpreadPct: true, maxSpreadPct: true, minVolume1h: true, minVolume24h: true, maxVolume24h: true,
    minVolumeRatio: true, minPotential4hProfit: true, minBuyLimit: true, minScore: true,
    maxAbsChange24hPct: true, minChange24hPct: true, maxChange24hPct: true, maxBuyVsAvgMid24h: true,
    maxBuyVsAvgLow24h: true, minSellVsAvgHigh24h: true, maxTradeAgeSeconds: true,
    minAlchProfitPerLimit: true, requireAlchProfit: true, taxExemptOnly: true,
  };
  for (const field of SPEC_FIELD_META) {
    assert.ok(sample[field.key], `unknown spec field in meta: ${field.key}`);
  }
});

test('matchesWikiList honours an override spec over the shipped default', () => {
  const watch = new Set<number>();
  // High-margin item that should pass a loosened ROI floor but fail a strict one.
  const high = item({ id: 5, roiPct: 6, netMargin: 600 });
  const loose = { minRoiPct: 999 }; // via override, should exclude everything
  const strict = { minRoiPct: 5 };
  assert.equal(matchesWikiList(high, 'starter_flips', watch, undefined, strict), true);
  assert.equal(matchesWikiList(high, 'starter_flips', watch, undefined, loose), false);
  // 'all' and 'watchlist' bypass overrides.
  assert.equal(matchesWikiList(high, 'all', watch, undefined, loose), true);
});


