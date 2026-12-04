import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMarginThreshold, pickMarginThresholdMatches } from './ai-chat.ts';
import type { MarketItem } from './types.ts';

function makeItem(overrides: Partial<MarketItem> & { id: number; netMargin: number }): MarketItem {
  return {
    name: `Item ${overrides.id}`,
    icon: '',
    members: true,
    buyPrice: 100,
    sellPrice: 100 + overrides.netMargin,
    tax: 0,
    volume1h: 50,
    volume24h: 500,
    change24hPct: 0,
    buyLimit: 100,
    potential4hProfit: null,
    score: 50,
    tier: 'B',
    ...overrides,
  } as MarketItem;
}

const items = [
  makeItem({ id: 1, netMargin: 180_000, volume1h: 20 }),
  makeItem({ id: 2, netMargin: 155_000, volume1h: 40 }),
  makeItem({ id: 3, netMargin: 150_000, volume1h: 10 }),
  makeItem({ id: 4, netMargin: 120_000, volume1h: 30 }),
  makeItem({ id: 5, netMargin: 90_000, volume1h: 5 }),
];

test('parseMarginThreshold extracts "150k" near margin words', () => {
  assert.equal(parseMarginThreshold('can you help me find a flip that has a margin of 150k'), 150_000);
  assert.equal(parseMarginThreshold('something with 1.5m profit'), 1_500_000);
  assert.equal(parseMarginThreshold('margin of 150,000'), 150_000);
});

test('parseMarginThreshold ignores messages without profit/margin intent', () => {
  assert.equal(parseMarginThreshold('hello'), null);
  assert.equal(parseMarginThreshold('how does the tax work'), null);
});

test('pickMarginThresholdMatches ranks at-or-above by net margin', () => {
  const picks = pickMarginThresholdMatches(items, 150_000, null);
  assert.deepEqual(picks.atOrAbove.map((i) => i.id), [1, 2, 3]);
  assert.deepEqual(picks.nearestBelow, []);
});

test('pickMarginThresholdMatches falls back to nearest below when nothing qualifies', () => {
  const picks = pickMarginThresholdMatches(items, 500_000, null);
  assert.deepEqual(picks.atOrAbove, []);
  assert.deepEqual(picks.nearestBelow.map((i) => i.id), [1, 2, 3]);
});

test('pickMarginThresholdMatches drops low-volume items', () => {
  const picks = pickMarginThresholdMatches(items, 100_000, null);
  assert.deepEqual(picks.atOrAbove.map((i) => i.id), [1, 2, 3, 4]);
});
