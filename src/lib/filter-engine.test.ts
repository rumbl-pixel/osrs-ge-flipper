import test from 'node:test';
import assert from 'node:assert/strict';
import type { MarketItem } from './types.ts';
import {
  BUDGET_TIERS,
  RISK_PROFILES,
  SCREENER_FAMILIES,
  SCREENER_SORT_OPTIONS,
  compareBySortKey,
  getRiskProfile,
  getSortValue,
  isTaxExempt,
  matchesFilterSpec,
  resolveAlchProfit,
  riskProfileSpec,
  scoreBreakdown,
} from './filter-engine.ts';

function makeItem(overrides: Partial<MarketItem> = {}): MarketItem {
  return {
    id: 1,
    name: 'Test Item',
    icon: 'Test_Item.png',
    members: true,
    buyLimit: 100,
    highAlch: null,
    buyPrice: 10_000,
    sellPrice: 11_000,
    highTime: 1_700_000_000,
    lowTime: 1_700_000_000,
    tax: 220,
    netMargin: 780,
    roiPct: 7.8,
    volume1h: 250,
    volume24h: 4_000,
    avgHigh24h: 11_000,
    avgLow24h: 10_000,
    change24hGp: 0,
    change24hPct: 0,
    potential4hProfit: 78_000,
    score: 72,
    tier: 'Strong',
    ...overrides,
  };
}

test('matchesFilterSpec: unset spec matches everything; inclusive price bounds', () => {
  const item = makeItem();
  assert.equal(matchesFilterSpec(item, {}), true);

  assert.equal(matchesFilterSpec(item, { minBuyPrice: 10_000 }), true);
  assert.equal(matchesFilterSpec(item, { maxBuyPrice: 10_000 }), true);
  assert.equal(matchesFilterSpec(item, { minBuyPrice: 10_001 }), false);
  assert.equal(matchesFilterSpec(item, { maxBuyPrice: 9_999 }), false);
});

test('matchesFilterSpec: null comparator fields fail bounded filters (never silently pass)', () => {
  const noChange = makeItem({ change24hPct: null });
  assert.equal(matchesFilterSpec(noChange, { maxAbsChange24hPct: 5 }), false);
  assert.equal(matchesFilterSpec(noChange, { minChange24hPct: -1 }), false);
  // But an unbounded value passes when no bound is requested.
  assert.equal(matchesFilterSpec(noChange, { minScore: 10 }), true);

  const noAvgLow = makeItem({ avgLow24h: null });
  assert.equal(matchesFilterSpec(noAvgLow, { maxBuyVsAvgLow24h: 0.99 }), false);
});

test('matchesFilterSpec: ROI, spread and volume-ratio windows behave as bands', () => {
  const item = makeItem({ buyPrice: 10_000, sellPrice: 10_400, roiPct: 4 });
  assert.equal(matchesFilterSpec(item, { minRoiPct: 1, maxRoiPct: 6 }), true);
  assert.equal(matchesFilterSpec(item, { maxRoiPct: 3 }), false);
  assert.equal(matchesFilterSpec(item, { minSpreadPct: 3, maxSpreadPct: 5 }), true);
  assert.equal(matchesFilterSpec(item, { maxSpreadPct: 3.5 }), false);

  // volume ratio 2×: expectedHourly = 4000/24 = 166.67; 250/166.67 = 1.5x → fails
  assert.equal(matchesFilterSpec(makeItem({ volume24h: 4_000, volume1h: 250 }), { minVolumeRatio: 2 }), false);
  assert.equal(matchesFilterSpec(makeItem({ volume24h: 4_000, volume1h: 400 }), { minVolumeRatio: 2 }), true);
});

test('matchesFilterSpec: freshness, membership, watchlist, tax and alch gates', () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const fresh = makeItem({ highTime: nowSec - 60, lowTime: nowSec - 30 });
  const stale = makeItem({ highTime: nowSec - 900, lowTime: nowSec - 1200 });
  assert.equal(matchesFilterSpec(fresh, { maxTradeAgeSeconds: 600 }), true);
  assert.equal(matchesFilterSpec(stale, { maxTradeAgeSeconds: 600 }), false);

  assert.equal(matchesFilterSpec(makeItem({ members: false }), { members: 'f2p' }), true);
  assert.equal(matchesFilterSpec(makeItem({ members: true }), { members: 'f2p' }), false);

  assert.equal(matchesFilterSpec(makeItem({ id: 7 }), { watchlistOnly: true }, { watchlist: new Set([7]) }), true);
  assert.equal(matchesFilterSpec(makeItem({ id: 7 }), { watchlistOnly: true }, { watchlist: new Set([8]) }), false);

  // Tax-exempt (<50 GP sell) passes taxExemptOnly; a 50 GP sell does not.
  assert.equal(matchesFilterSpec(makeItem({ sellPrice: 49, buyPrice: 45 }), { taxExemptOnly: true }), true);
  assert.equal(matchesFilterSpec(makeItem({ sellPrice: 50, buyPrice: 45 }), { taxExemptOnly: true }), false);
  // Explicit exempt ID (Old school bond) above 50 GP passes.
  assert.equal(isTaxExempt({ id: 13190, sellPrice: 14_000_000 }), true);
});

test('resolveAlchProfit prefers precomputed field and falls back to raw math', () => {
  assert.equal(resolveAlchProfit(makeItem({ alchProfit: 1234 }), 100), 1234);
  assert.equal(resolveAlchProfit(makeItem({ highAlch: 12_000, buyPrice: 11_500 }), 100), 400);
  assert.equal(resolveAlchProfit(makeItem({ highAlch: null }), 100), null);

  assert.equal(matchesFilterSpec(makeItem({ alchProfit: 500 }), { requireAlchProfit: true }), true);
  assert.equal(matchesFilterSpec(makeItem({ alchProfit: -1 }), { requireAlchProfit: true }), false);

  const alchPerLimit = makeItem({ alchProfit: 500, buyLimit: 100 });
  assert.equal(matchesFilterSpec(alchPerLimit, { minAlchProfitPerLimit: 50_000 }), true);
  assert.equal(matchesFilterSpec(alchPerLimit, { minAlchProfitPerLimit: 50_001 }), false);
});

test('getSortValue / compareBySortKey: direction, nulls sink, deterministic tie-break', () => {
  const a = makeItem({ id: 1, netMargin: 500, volume1h: 100 });
  const b = makeItem({ id: 2, netMargin: 900, volume1h: 50 });
  const noMargin = makeItem({ id: 3, netMargin: 0 });

  assert.equal(getSortValue(a, 'netMargin'), 500);
  assert.equal(getSortValue(makeItem({ netMargin: 3, volume1h: 2 }), 'marginTimesVolume'), 6);

  assert.ok(compareBySortKey(b, a, 'netMargin', 'desc') < 0); // higher margin first
  assert.ok(compareBySortKey(b, a, 'netMargin', 'asc') > 0);

  // Null change24hPct always sorts to the bottom regardless of direction.
  const withChange = makeItem({ id: 1, change24hPct: 5 });
  const withoutChange = makeItem({ id: 2, change24hPct: null });
  assert.ok(compareBySortKey(withoutChange, withChange, 'change24hPct', 'desc') > 0);
  assert.ok(compareBySortKey(withoutChange, withChange, 'change24hPct', 'asc') > 0);

  // Equal values fall back to id for deterministic ordering.
  const tie1 = makeItem({ id: 5, volume1h: 10 });
  const tie2 = makeItem({ id: 9, volume1h: 10 });
  assert.ok(compareBySortKey(tie1, tie2, 'score', 'desc') < 0);
});

test('taxonomy exports are internally consistent', () => {
  const familyIds = new Set(SCREENER_FAMILIES.map((f) => f.id));
  assert.ok(familyIds.has('starter') && familyIds.has('profit') && familyIds.has('momentum'));

  const sortKeys = new Set(SCREENER_SORT_OPTIONS.map((s) => s.key));
  for (const key of ['score', 'netMargin', 'roiPct', 'potential4hProfit', 'marginTimesVolume']) {
    assert.ok(sortKeys.has(key as never), `missing sort key ${key}`);
  }

  assert.equal(BUDGET_TIERS[0].cap, null);
  assert.ok(BUDGET_TIERS.some((t) => t.cap === 5_000_000));

  assert.equal(getRiskProfile('safe').id, 'safe');
  assert.equal(getRiskProfile('nope' as never).id, 'balanced'); // fallback
  const spec = riskProfileSpec(RISK_PROFILES[0]);
  assert.equal(spec.minScore, RISK_PROFILES[0].minScore);
});

test('scoreBreakdown mirrors the canonical scorer', () => {
  const breakdown = scoreBreakdown(makeItem({ netMargin: 500, roiPct: 5, volume1h: 800, volume24h: 20_000 }));
  assert.equal(breakdown.total, breakdown.liquidity + breakdown.roi + breakdown.capacity);
  assert.ok(breakdown.liquidity <= 35 && breakdown.roi <= 30 && breakdown.capacity <= 35);

  const thin = scoreBreakdown(makeItem({ netMargin: 0 }));
  assert.equal(thin.total, 0);
});
