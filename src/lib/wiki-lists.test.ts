import test from 'node:test';
import assert from 'node:assert/strict';
import type { MarketItem } from './types.ts';
import {
  WIKI_LIST_DEFS,
  buildNextSuggestions,
  calcAlchProfit,
  matchesWikiList,
} from './wiki-lists.ts';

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

test('WIKI_LIST_DEFS exposes all 14 curated lists in order with concise labels', () => {
  assert.deepEqual(
    WIKI_LIST_DEFS.map((d) => [d.id, d.label]),
    [
      ['top_picks', 'Top Picks'],
      ['high_volume', 'High Vol'],
      ['low_vol_margins', 'Low Vol Wide'],
      ['fresh_movers', 'Fresh Movers'],
      ['at_24h_lows', 'At 24h Lows'],
      ['at_24h_highs', 'At 24h Highs'],
      ['high_margin', 'High Margin'],
      ['overnight', 'Overnight'],
      ['dumps_24h', '24h Dumps'],
      ['high_alch', 'Alch Profit'],
      ['f2p', 'F2P'],
      ['tax_free', 'Tax-Free'],
      ['all', 'All Wiki'],
      ['watchlist', 'Watchlist'],
    ]
  );
});

test('calcAlchProfit computes highAlch - buyPrice - natureRunePrice and handles null highAlch', () => {
  const noAlch = makeItem({ highAlch: null, buyPrice: 500 });
  assert.equal(calcAlchProfit(noAlch), null);

  const runePlate = makeItem({ highAlch: 39_000, buyPrice: 38_400 });
  assert.equal(calcAlchProfit(runePlate), 500);
  assert.equal(calcAlchProfit(runePlate, 150), 450);
});

test('matchesWikiList evaluates top_picks, high_volume, high_margin, overnight, dumps_24h', () => {
  const emptyWatch = new Set<number>();

  const topPick = makeItem({ netMargin: 500, score: 55, volume1h: 10 });
  assert.equal(matchesWikiList(topPick, 'top_picks', emptyWatch), true);
  assert.equal(
    matchesWikiList(makeItem({ netMargin: 500, score: 54, volume1h: 100 }), 'top_picks', emptyWatch),
    false
  );
  assert.equal(
    matchesWikiList(makeItem({ netMargin: 500, score: 80, volume1h: 9 }), 'top_picks', emptyWatch),
    false
  );

  assert.equal(
    matchesWikiList(makeItem({ netMargin: 5, volume1h: 1000 }), 'high_volume', emptyWatch),
    true
  );
  assert.equal(
    matchesWikiList(makeItem({ netMargin: 5, volume1h: 999 }), 'high_volume', emptyWatch),
    false
  );

  assert.equal(
    matchesWikiList(makeItem({ netMargin: 50_000, volume24h: 20 }), 'high_margin', emptyWatch),
    true
  );
  assert.equal(
    matchesWikiList(makeItem({ netMargin: 49_999, volume24h: 500 }), 'high_margin', emptyWatch),
    false
  );

  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 100, volume24h: 500, roiPct: 5, score: 50 }),
      'overnight',
      emptyWatch
    ),
    true
  );
  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 100, volume24h: 500, roiPct: 16, score: 80 }),
      'overnight',
      emptyWatch
    ),
    false
  );

  assert.equal(
    matchesWikiList(
      makeItem({ change24hPct: -3.5, volume24h: 60, buyPrice: 1000 }),
      'dumps_24h',
      emptyWatch
    ),
    true
  );
  assert.equal(
    matchesWikiList(
      makeItem({ change24hPct: null, volume24h: 500, buyPrice: 10_000 }),
      'dumps_24h',
      emptyWatch
    ),
    false
  );
});

test('matchesWikiList evaluates high_alch, f2p, tax_free, watchlist, and all', () => {
  const watch = new Set<number>([42]);

  const alchItem = makeItem({ highAlch: 12_000, buyPrice: 11_500, volume24h: 50 });
  assert.equal(matchesWikiList(alchItem, 'high_alch', watch), true);
  assert.equal(matchesWikiList(alchItem, 'high_alch', watch, 500), false);
  assert.equal(
    matchesWikiList(makeItem({ highAlch: null, volume24h: 500 }), 'high_alch', watch),
    false
  );

  const f2pItem = makeItem({ members: false, netMargin: 10, volume24h: 100 });
  assert.equal(matchesWikiList(f2pItem, 'f2p', watch), true);
  assert.equal(
    matchesWikiList(makeItem({ members: true, netMargin: 100, volume24h: 1000 }), 'f2p', watch),
    false
  );

  const taxFree = makeItem({ sellPrice: 49, buyPrice: 45, netMargin: 4, volume24h: 1000 });
  assert.equal(matchesWikiList(taxFree, 'tax_free', watch), true);
  // Explicitly tax-exempt item ID (13190 = Old school bond) is tax-free even above 50 GP
  const exemptBond = makeItem({
    id: 13190,
    sellPrice: 14_000_000,
    buyPrice: 13_900_000,
    netMargin: 100_000,
    volume24h: 2000,
  });
  assert.equal(matchesWikiList(exemptBond, 'tax_free', watch), true);
  assert.equal(
    matchesWikiList(
      makeItem({ sellPrice: 50, buyPrice: 45, netMargin: 4, volume24h: 2000 }),
      'tax_free',
      watch
    ),
    false
  );

  assert.equal(matchesWikiList(makeItem({ id: 42 }), 'watchlist', watch), true);
  assert.equal(matchesWikiList(makeItem({ id: 99 }), 'watchlist', watch), false);
  assert.equal(matchesWikiList(makeItem({ netMargin: -500, volume24h: 0 }), 'all', watch), true);
});

test('matchesWikiList evaluates low_vol_margins, fresh_movers, at_24h_lows, and at_24h_highs', () => {
  const emptyWatch = new Set<number>();

  assert.equal(
    matchesWikiList(makeItem({ netMargin: 30_000, volume24h: 25 }), 'low_vol_margins', emptyWatch),
    true
  );
  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 30_000, volume24h: 100_000 }),
      'low_vol_margins',
      emptyWatch
    ),
    false
  );
  assert.equal(
    matchesWikiList(makeItem({ netMargin: 24_999, volume24h: 50 }), 'low_vol_margins', emptyWatch),
    false
  );

  const nowSec = Math.floor(Date.now() / 1000);
  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 100, volume24h: 300, highTime: nowSec - 120, lowTime: nowSec - 180 }),
      'fresh_movers',
      emptyWatch
    ),
    true
  );
  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 100, volume24h: 300, highTime: nowSec - 1200, lowTime: nowSec - 1500 }),
      'fresh_movers',
      emptyWatch
    ),
    false
  );

  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 100, volume24h: 600, avgLow24h: 10_000, buyPrice: 9_800 }),
      'at_24h_lows',
      emptyWatch
    ),
    true
  );
  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 100, volume24h: 600, avgLow24h: 10_000, buyPrice: 9_950 }),
      'at_24h_lows',
      emptyWatch
    ),
    false
  );

  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 100, volume24h: 600, avgHigh24h: 10_000, sellPrice: 10_200 }),
      'at_24h_highs',
      emptyWatch
    ),
    true
  );
  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 100, volume24h: 600, avgHigh24h: 10_000, sellPrice: 10_050 }),
      'at_24h_highs',
      emptyWatch
    ),
    false
  );
});

test('buildNextSuggestions enforces cashStackCap, members filter, skippedIds, qty clamping, and ranking', () => {
  const expensive = makeItem({
    id: 10,
    name: 'Twisted bow',
    buyPrice: 1_500_000_000,
    sellPrice: 1_510_000_000,
    netMargin: 5_000_000,
    buyLimit: 8,
    volume1h: 20,
    score: 92,
  });
  const primeFlip = makeItem({
    id: 20,
    name: 'Dragon bones',
    buyPrice: 2_500,
    sellPrice: 2_650,
    netMargin: 97,
    roiPct: 3.88,
    buyLimit: 7_500,
    volume1h: 3_500,
    score: 88,
  });
  const f2pFlip = makeItem({
    id: 30,
    name: 'Nature rune',
    members: false,
    buyPrice: 100,
    sellPrice: 108,
    netMargin: 6,
    roiPct: 6,
    buyLimit: 18_000,
    volume1h: 5_000,
    score: 75,
  });
  const thinVolume = makeItem({
    id: 40,
    name: 'Illiquid relic',
    buyPrice: 5_000,
    sellPrice: 6_000,
    netMargin: 880,
    volume1h: 4,
    score: 70,
  });
  const negativeMargin = makeItem({
    id: 50,
    name: 'Losing flip',
    buyPrice: 1_000,
    sellPrice: 1_010,
    netMargin: -10,
    volume1h: 500,
    score: 0,
  });
  const dipItem = makeItem({
    id: 60,
    name: 'Dumped whip',
    buyPrice: 1_400_000,
    sellPrice: 1_460_000,
    netMargin: 30_800,
    roiPct: 2.2,
    buyLimit: null,
    volume1h: 45,
    change24hPct: -5.2,
    score: 68,
  });

  const pool = [expensive, primeFlip, f2pFlip, thinVolume, negativeMargin, dipItem];

  // Cash stack of 2M excludes Twisted bow, caps Dragon bones qty to floor(2M / 2500) = 800,
  // and caps Dumped whip (null buyLimit -> default 100) to floor(2M / 1.4M) = 1.
  const under2m = buildNextSuggestions(pool, { cashStackCap: 2_000_000 });
  assert.deepEqual(
    under2m.map((s) => s.item.id),
    [20, 30, 60]
  );

  const bones = under2m.find((s) => s.item.id === 20)!;
  assert.equal(bones.recommendedQty, 800);
  assert.equal(bones.capitalRequired, 2_000_000);
  assert.equal(bones.estProfit, 800 * 97);
  assert.equal(bones.tag, 'PRIME · 88');

  const whip = under2m.find((s) => s.item.id === 60)!;
  assert.equal(whip.recommendedQty, 1);
  assert.equal(whip.capitalRequired, 1_400_000);
  assert.equal(whip.tag, '24H DIP -5.2%');

  // Skip filtering removes skipped IDs
  const skipped = buildNextSuggestions(pool, {
    cashStackCap: 2_000_000,
    skippedIds: new Set([20]),
  });
  assert.deepEqual(
    skipped.map((s) => s.item.id),
    [30, 60]
  );

  // Ignored gear IDs are also excluded from suggestions
  const ignored = buildNextSuggestions(pool, {
    cashStackCap: 2_000_000,
    ignoredIds: new Set([30, 60]),
  });
  assert.deepEqual(
    ignored.map((s) => s.item.id),
    [20]
  );

  // Members filter: f2p only
  const f2pOnly = buildNextSuggestions(pool, { members: 'f2p' });
  assert.deepEqual(
    f2pOnly.map((s) => s.item.id),
    [30]
  );

  // Limit truncation
  const topOne = buildNextSuggestions(pool, { limit: 1 });
  assert.equal(topOne.length, 1);
});
