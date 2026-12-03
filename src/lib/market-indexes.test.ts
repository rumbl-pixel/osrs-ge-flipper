import assert from 'node:assert/strict';
import test from 'node:test';
import { computeMarketIndexes, MARKET_INDEX_DEFINITIONS } from './market-indexes.ts';
import type { MarketItem } from './types.ts';

function makeItem(id: number, name: string, overrides: Partial<MarketItem> = {}): MarketItem {
  return {
    id,
    name,
    icon: `${name}.png`,
    members: true,
    buyLimit: 100,
    highAlch: 1000,
    buyPrice: 100_000,
    sellPrice: 105_000,
    highTime: 1_700_000_000,
    lowTime: 1_700_000_000,
    tax: 2_100,
    netMargin: 2_900,
    roiPct: 2.9,
    volume1h: 50,
    volume24h: 1_000,
    avgHigh24h: 104_000,
    avgLow24h: 101_000,
    change24hGp: 1_000,
    change24hPct: 1.0,
    potential4hProfit: 290_000,
    score: 70,
    tier: 'Strong',
    ...overrides,
  };
}

test('computeMarketIndexes handles empty input cleanly', () => {
  const summaries = computeMarketIndexes([]);
  assert.equal(summaries.length, MARKET_INDEX_DEFINITIONS.length);
  assert.equal(summaries.length, 5);

  for (const summary of summaries) {
    assert.equal(summary.matchedCount, 0);
    assert.equal(summary.avgChange24hPct, null);
    assert.equal(summary.totalVolume24h, 0);
    assert.equal(summary.topMover, null);
    assert.ok(summary.itemIds.length > 0);
  }
});

test('computeMarketIndexes calculates averages, volume, and top mover by absolute % change', () => {
  const items: MarketItem[] = [
    makeItem(20997, 'Twisted bow', { change24hPct: 2.5, volume24h: 120 }),
    makeItem(27277, "Tumeken's shadow (uncharged)", { change24hPct: -4.5, volume24h: 80 }),
    makeItem(22486, 'Scythe of vitur (uncharged)', { change24hPct: null, volume24h: 50 }),
    makeItem(4151, 'Abyssal whip', { change24hPct: 3.2, volume24h: 4_000 }),
    makeItem(26219, "Osmumten's fang", { change24hPct: 1.8, volume24h: 6_000 }),
    makeItem(13190, 'Old school bond', { change24hPct: 5.0, volume24h: 25_000 }),
  ];

  const summaries = computeMarketIndexes(items);
  const byId = new Map(summaries.map((s) => [s.id, s]));

  const megaRares = byId.get('mega_rares');
  assert.ok(megaRares);
  assert.equal(megaRares.matchedCount, 3);
  assert.equal(megaRares.totalVolume24h, 250);
  assert.equal(megaRares.avgChange24hPct, -1.0); // (2.5 + -4.5) / 2, null ignored
  assert.deepEqual(megaRares.topMover, {
    id: 27277,
    name: "Tumeken's shadow (uncharged)",
    icon: "Tumeken's shadow (uncharged).png",
    change24hPct: -4.5,
  });

  const pvmGear = byId.get('pvm_gear');
  assert.ok(pvmGear);
  assert.equal(pvmGear.matchedCount, 2);
  assert.equal(pvmGear.totalVolume24h, 10_000);
  assert.ok(pvmGear.avgChange24hPct !== null);
  assert.ok(Math.abs(pvmGear.avgChange24hPct - 2.5) < 1e-9);
  assert.deepEqual(pvmGear.topMover, {
    id: 4151,
    name: 'Abyssal whip',
    icon: 'Abyssal whip.png',
    change24hPct: 3.2,
  });

  const pvmSupplies = byId.get('pvm_supplies');
  assert.ok(pvmSupplies);
  assert.equal(pvmSupplies.matchedCount, 0);
  assert.equal(pvmSupplies.avgChange24hPct, null);
  assert.equal(pvmSupplies.topMover, null);

  const bonds = byId.get('bonds_staples');
  assert.ok(bonds);
  assert.equal(bonds.matchedCount, 1);
  assert.equal(bonds.avgChange24hPct, 5.0);
  assert.equal(bonds.totalVolume24h, 25_000);
});
