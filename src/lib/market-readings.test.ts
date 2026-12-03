import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyMarketRegime,
  computeMarketTodayReading,
  formatOrdinal,
  type MarketReadingSample,
} from './market-readings.ts';
import type { MarketItem } from './types.ts';

function makeItem(overrides: Partial<MarketItem> = {}): MarketItem {
  return {
    id: 1,
    name: 'Test Item',
    icon: 'Test_Item.png',
    members: true,
    buyLimit: 100,
    highAlch: null,
    buyPrice: 1_000_000,
    sellPrice: 1_050_000,
    highTime: 1_700_000_000,
    lowTime: 1_700_000_000,
    tax: 21_000,
    netMargin: 29_000,
    roiPct: 2.9,
    volume1h: 50,
    volume24h: 1_200,
    avgHigh24h: 1_050_000,
    avgLow24h: 1_000_000,
    change24hGp: 0,
    change24hPct: 0,
    potential4hProfit: 2_900_000,
    score: 80,
    tier: 'Prime',
    ...overrides,
  };
}

test('classifyMarketRegime maps delta percentages across all 5 regimes', () => {
  assert.equal(classifyMarketRegime(35), 'Hot');
  assert.equal(classifyMarketRegime(20), 'Hot');
  assert.equal(classifyMarketRegime(19), 'Active');
  assert.equal(classifyMarketRegime(8), 'Active');
  assert.equal(classifyMarketRegime(0), 'Normal');
  assert.equal(classifyMarketRegime(-11), 'Normal');
  assert.equal(classifyMarketRegime(-12), 'Quiet');
  assert.equal(classifyMarketRegime(-34), 'Quiet');
  assert.equal(classifyMarketRegime(-35), 'Thin');
  assert.equal(classifyMarketRegime(-80), 'Thin');
});

test('formatOrdinal formats English ordinals including teen exceptions and bounds', () => {
  assert.equal(formatOrdinal(0), '1st');
  assert.equal(formatOrdinal(1), '1st');
  assert.equal(formatOrdinal(2), '2nd');
  assert.equal(formatOrdinal(3), '3rd');
  assert.equal(formatOrdinal(4), '4th');
  assert.equal(formatOrdinal(11), '11th');
  assert.equal(formatOrdinal(12), '12th');
  assert.equal(formatOrdinal(13), '13th');
  assert.equal(formatOrdinal(21), '21st');
  assert.equal(formatOrdinal(22), '22nd');
  assert.equal(formatOrdinal(23), '23rd');
  assert.equal(formatOrdinal(50), '50th');
  assert.equal(formatOrdinal(150), '99th');
});

test('computeMarketTodayReading filters invalid/ignored items and computes top-25 cycle profit', () => {
  const empty = computeMarketTodayReading([]);
  assert.equal(empty.top25Count, 0);
  assert.equal(empty.top25CycleProfit, 0);
  assert.equal(empty.regime, 'Thin');

  // Create 30 items: top 25 should each contribute netMargin * min(buyLimit, floor(vol1h * 3))
  const items: MarketItem[] = [];
  for (let i = 1; i <= 30; i += 1) {
    items.push(
      makeItem({
        id: i,
        name: `Item ${i}`,
        score: i <= 25 ? 85 : 50,
        buyLimit: 200,
        volume1h: 50, // floor(50 * 3) = 150 < 200 -> fillableQty = 150
        netMargin: 40_000, // 40k * 150 = 6M per item -> 25 * 6M = 150M total
        roiPct: 3.0,
      })
    );
  }
  // Add an ignored item with huge profit + an illiquid item + a negative-margin item
  items.push(
    makeItem({ id: 999, score: 99, netMargin: 500_000, buyLimit: 1000, volume1h: 500 }),
    makeItem({ id: 998, score: 99, netMargin: 500_000, buyLimit: 1000, volume1h: 5 }), // vol1h < 10
    makeItem({ id: 997, score: 99, netMargin: -10_000, buyLimit: 1000, volume1h: 500 }),
    makeItem({ id: 996, score: 99, netMargin: 500_000, buyLimit: null, volume1h: 500 })
  );

  const reading = computeMarketTodayReading(items, [], new Set([999]));
  assert.equal(reading.top25Count, 25);
  assert.equal(reading.top25CycleProfit, 150_000_000);
  assert.equal(reading.typicalRoiPct, 3.0);
  // 150M vs calibrated 133M -> +13% -> Active
  assert.equal(reading.deltaVsUsualPct, 13);
  assert.equal(reading.regime, 'Active');
  assert.ok(reading.percentile14d > 50 && reading.percentile14d <= 99);
});

test('computeMarketTodayReading uses empirical percentile and history median once >=24 samples exist', () => {
  const items = Array.from({ length: 25 }, (_, idx) =>
    makeItem({
      id: idx + 1,
      score: 80,
      buyLimit: 100,
      volume1h: 100,
      netMargin: 50_000, // 5M * 25 = 125M
      roiPct: 2.5,
    })
  );

  // 24 historical samples ranging from 60M to 117.5M (all below 125M except 2 above)
  const history: MarketReadingSample[] = Array.from({ length: 24 }, (_, idx) => ({
    hourMs: 1_700_000_000_000 + idx * 3_600_000,
    cycleProfit: idx < 22 ? 80_000_000 + idx * 1_500_000 : 140_000_000,
    typicalRoiPct: 2.0,
  }));

  const reading = computeMarketTodayReading(items, history);
  assert.equal(reading.sampleHours, 24);
  assert.equal(reading.top25CycleProfit, 125_000_000);
  assert.equal(reading.usualRoiPct, 2.0);
  // 22 / 24 = 91.67% -> 92nd percentile
  assert.equal(reading.percentile14d, 92);
  assert.equal(reading.regime, 'Hot');
});
