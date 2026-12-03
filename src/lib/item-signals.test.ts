import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateFlipScore } from './ge-math.ts';
import { computeItemSignals } from './item-signals.ts';
import type { MarketItem } from './types.ts';

function makeItem(overrides: Partial<MarketItem> = {}): MarketItem {
  return {
    id: 4151,
    name: 'Abyssal whip',
    icon: 'Abyssal whip.png',
    members: true,
    buyLimit: 70,
    highAlch: 72000,
    buyPrice: 1_500_000,
    sellPrice: 1_600_000,
    highTime: 1_700_000_000,
    lowTime: 1_700_000_000,
    tax: 32_000,
    netMargin: 68_000,
    roiPct: 4.53,
    volume1h: 2_000,
    volume24h: 50_000,
    avgHigh24h: 1_590_000,
    avgLow24h: 1_540_000,
    change24hGp: -20_000,
    change24hPct: -1.3,
    potential4hProfit: 4_760_000,
    score: 83,
    tier: 'Prime',
    ...overrides,
  };
}

test('computeItemSignals matches calculateFlipScore exactly and flags 24H DIP on fresh Prime item', () => {
  const nowSec = 1_700_000_120; // 2 mins after trade
  const item = makeItem();
  const report = computeItemSignals(item, nowSec);
  const expected = calculateFlipScore(item);

  assert.equal(report.isStale, false);
  assert.ok(report.badges.some((b) => b.id === 'dip_24h'));
  assert.equal(report.breakdown.total, expected.score);
  assert.equal(report.breakdown.tier, expected.tier);
  assert.equal(report.breakdown.tier, 'Prime');
  assert.equal(report.breakdown.factors.length, 3);
});

test('computeItemSignals flags STALE when last trade is >30m old', () => {
  const nowSec = 1_700_003_600; // 60 mins after trade
  const report = computeItemSignals(makeItem(), nowSec);
  assert.equal(report.isStale, true);
  assert.ok(report.badges.some((b) => b.id === 'stale'));
});

test('computeItemSignals flags HIGH LIQ and TAX FREE on cheap high-vol item', () => {
  const nowSec = 1_700_000_060;
  const report = computeItemSignals(
    makeItem({
      id: 556,
      name: 'Air rune',
      buyPrice: 4,
      sellPrice: 5,
      tax: 0,
      netMargin: 1,
      roiPct: 25,
      volume24h: 5_000_000,
      avgLow24h: 4,
      avgHigh24h: 5,
    }),
    nowSec
  );
  assert.ok(report.badges.some((b) => b.id === 'high_liq'));
  assert.ok(report.badges.some((b) => b.id === 'tax_free'));
});

test('computeItemSignals caps negative-margin items at score 0 (Thin) and emits NEG MARGIN badge', () => {
  const nowSec = 1_700_000_060;
  const losingItem = makeItem({
    buyPrice: 1_500_000,
    sellPrice: 1_510_000,
    tax: 30_200,
    netMargin: -20_200,
    roiPct: -1.35,
    volume1h: 5_000,
    volume24h: 250_000,
    score: 0,
    tier: 'Thin',
  });
  const report = computeItemSignals(losingItem, nowSec);

  assert.equal(report.breakdown.total, 0);
  assert.equal(report.breakdown.tier, 'Thin');
  assert.deepEqual(
    report.breakdown.factors.map((f) => f.score),
    [0, 0, 0]
  );
  assert.ok(report.badges.some((b) => b.id === 'neg_margin' && b.tone === 'danger'));
});
