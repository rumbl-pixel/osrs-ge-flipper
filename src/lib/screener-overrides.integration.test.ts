import test from 'node:test';
import assert from 'node:assert/strict';
import type { MarketItem } from './types.ts';
import { matchesFilterSpec, type FilterSpec } from './filter-engine.ts';
import { matchesWikiList, getWikiListDef } from './wiki-lists.ts';
import {
  SPEC_FIELD_META,
  applySpecOverrides,
  countOverrides,
  normalizeOverrideStore,
  type OverrideStore,
} from './screener-overrides.ts';

function makeItem(overrides: Partial<MarketItem> = {}): MarketItem {
  return {
    id: 1,
    name: 'Test Item',
    icon: 'icon.png',
    members: true,
    buyLimit: 1000,
    highAlch: 0,
    buyPrice: 1000,
    sellPrice: 1030,
    highTime: null,
    lowTime: null,
    tax: 20,
    netMargin: 10,
    roiPct: 3,
    volume1h: 100,
    volume24h: 2400,
    avgHigh24h: 1030,
    avgLow24h: 1000,
    change24hGp: 0,
    change24hPct: 0,
    potential4hProfit: 10_000,
    score: 50,
    tier: 'Solid',
    ...overrides,
  };
}

const EMPTY_WATCHLIST: ReadonlySet<number> = new Set<number>();

test('a null numeric override removes a shipped bound', () => {
  const base: FilterSpec = { minRoiPct: 2 };
  const merged = applySpecOverrides(base, { minRoiPct: null });
  assert.deepEqual(merged, { minRoiPct: null });

  // With the shipped bound a 0%-ROI item fails...
  assert.equal(matchesFilterSpec(makeItem({ roiPct: 0 }), base), false);
  // ...but with the bound removed any ROI passes.
  assert.equal(matchesFilterSpec(makeItem({ roiPct: 0 }), merged), true);
  assert.equal(matchesFilterSpec(makeItem({ roiPct: -5 }), merged), true);
  assert.equal(matchesFilterSpec(makeItem({ roiPct: 3 }), merged), true);
});

test('matchesWikiList applies an override spec that excludes a low-ROI item', () => {
  const item = makeItem({ roiPct: 3 });

  // No override: the shipped starter_flips spec (minRoiPct 1) admits our item,
  // provided it also clears the other shipped gates.
  const permissive = makeItem({
    roiPct: 3,
    netMargin: 30,
    buyPrice: 1000,
    sellPrice: 1060,
    volume1h: 100,
    volume24h: 2400,
    potential4hProfit: 30_000,
  });
  assert.equal(matchesWikiList(permissive, 'starter_flips', EMPTY_WATCHLIST), true);

  // Override raises the floor to 50% ROI, so a 3%-ROI item is excluded.
  const overrideSpec = applySpecOverrides(getWikiListDef('starter_flips').spec, {
    minRoiPct: 50,
  });
  assert.equal(overrideSpec.minRoiPct, 50);
  assert.equal(matchesWikiList(item, 'starter_flips', EMPTY_WATCHLIST, undefined, overrideSpec), false);
  // Sanity: the same item clears the shipped spec's ROI gate on its own.
  assert.equal(matchesFilterSpec(item, { minRoiPct: 1 }), true);
});

test('normalizeOverrideStore round-trips a store containing a null value', () => {
  const store: OverrideStore = {
    starter_flips: { minRoiPct: null, requireAlchProfit: true },
    high_margin: { minNetMargin: 75_000 },
  };
  const normalized = normalizeOverrideStore(JSON.parse(JSON.stringify(store)));
  assert.deepEqual(normalized, store);
  assert.equal(normalized.starter_flips.minRoiPct, null);
  assert.ok('minRoiPct' in normalized.starter_flips);
  assert.equal(normalized.high_margin.minNetMargin, 75_000);
});

test('countOverrides counts null entries as active overrides', () => {
  const store: OverrideStore = {
    starter_flips: { minRoiPct: null, maxBuyPrice: 1_000_000, taxExemptOnly: false },
    high_margin: {},
  };
  assert.equal(countOverrides('starter_flips', store), 3);
  assert.equal(countOverrides('high_margin', store), 0);
  assert.equal(countOverrides('does_not_exist', store), 0);
});

test('SPEC_FIELD_META covers representative keys with label and hint', () => {
  const byKey = new Map(SPEC_FIELD_META.map((f) => [f.key, f]));
  for (const key of [
    'minRoiPct',
    'maxVolume24h',
    'minBuyPrice',
    'minVolumeRatio',
    'maxTradeAgeSeconds',
    'requireAlchProfit',
    'taxExemptOnly',
  ] as const) {
    assert.ok(byKey.has(key), `missing meta for ${key}`);
  }
  for (const meta of SPEC_FIELD_META) {
    assert.ok(meta.label.trim().length > 0, `empty label for ${meta.key}`);
    assert.ok(meta.hint.trim().length > 0, `empty hint for ${meta.key}`);
    assert.ok(
      ['gp', 'number', 'percent', 'ratio', 'seconds', 'boolean'].includes(meta.format),
      `invalid format for ${meta.key}`
    );
  }
  assert.equal(byKey.get('requireAlchProfit')?.format, 'boolean');
  assert.equal(byKey.get('minRoiPct')?.format, 'percent');
});
