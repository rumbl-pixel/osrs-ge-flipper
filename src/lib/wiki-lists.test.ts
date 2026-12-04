import test from 'node:test';
import assert from 'node:assert/strict';
import type { MarketItem } from './types.ts';
import {
  DEFAULT_PINNED_SCREENERS,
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

test('WIKI_LIST_DEFS exposes all 24 curated screeners in order with concise labels', () => {
  assert.equal(WIKI_LIST_DEFS.length, 24);
  assert.deepEqual(
    WIKI_LIST_DEFS.map((d) => [d.id, d.label]),
    [
      ['all', 'Flip'],
      ['starter_flips', 'Starter Flips'],
      ['high_margin', 'High Margin'],
      ['price_dip', 'Price Dip'],
      ['dumps_24h', 'Dumps'],
      ['bulk_margin', 'Bulk Margin'],
      ['high_volume', 'High Volume'],
      ['at_24h_lows', 'ATL / Lows'],
      ['spikes', 'Spikes'],
      ['stable_flips', 'Stable Flips'],
      ['f2p', 'F2P'],
      ['volume_spike', 'Volume Spike'],
      ['oversold_dip', 'Oversold Dip'],
      ['momentum_recovery', 'Momentum Recovery'],
      ['low_volatility', 'Low Volatility'],
      ['volatile', 'Volatile'],
      ['top_picks', 'Top Picks'],
      ['low_vol_margins', 'Low Vol Wide'],
      ['fresh_movers', 'Fresh Movers'],
      ['at_24h_highs', 'At 24h Highs'],
      ['overnight', 'Overnight'],
      ['high_alch', 'Alch Profit'],
      ['tax_free', 'Tax-Free'],
      ['watchlist', 'Watchlist'],
    ]
  );
  assert.deepEqual(
    [...DEFAULT_PINNED_SCREENERS],
    ['all', 'starter_flips', 'high_margin', 'price_dip', 'dumps_24h', 'bulk_margin', 'high_volume']
  );
  assert.equal(WIKI_LIST_DEFS[0].locked, true);
  for (const def of WIKI_LIST_DEFS) {
    assert.ok(def.description.trim().length > 0, `Missing description for ${def.id}`);
  }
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
      makeItem({ netMargin: 30_000, volume24h: 100_001 }),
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

test('matchesWikiList evaluates all 10 new preset screeners accurately', () => {
  const emptyWatch = new Set<number>();

  // starter_flips (Gielinor Gains isStarterValue): ROI >= 1%, buy <= 5M,
  // 4h potential >= 25K, vol24h >= 200, vol1h >= 10.
  assert.equal(
    matchesWikiList(
      makeItem({ buyPrice: 120_000, sellPrice: 128_000, netMargin: 5_440, roiPct: 4.53, volume24h: 800, volume1h: 50, buyLimit: 10, potential4hProfit: 54_400 }),
      'starter_flips',
      emptyWatch
    ),
    true
  );
  assert.equal(
    matchesWikiList(
      makeItem({ buyPrice: 600_000, netMargin: 20_000, roiPct: 3.33, volume24h: 800, volume1h: 50, buyLimit: 1, potential4hProfit: 20_000 }),
      'starter_flips',
      emptyWatch
    ),
    false
  );

  // price_dip: buyPrice <= avg24hMid * 0.98
  assert.equal(
    matchesWikiList(
      makeItem({ buyPrice: 9_700, sellPrice: 10_100, netMargin: 198, volume24h: 200, avgLow24h: 9_900, avgHigh24h: 10_100 }),
      'price_dip',
      emptyWatch
    ),
    true
  );
  assert.equal(
    matchesWikiList(
      makeItem({ buyPrice: 9_950, sellPrice: 10_100, netMargin: 10, volume24h: 200, avgLow24h: 9_900, avgHigh24h: 10_100 }),
      'price_dip',
      emptyWatch
    ),
    false
  );

  // bulk_margin: netMargin > 0, volume1h >= 500, buyLimit >= 500, potential4hProfit >= 50_000
  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 100, volume1h: 600, buyLimit: 1_000, potential4hProfit: 100_000 }),
      'bulk_margin',
      emptyWatch
    ),
    true
  );
  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 100, volume1h: 600, buyLimit: 400, potential4hProfit: 40_000 }),
      'bulk_margin',
      emptyWatch
    ),
    false
  );

  // spikes: change24hPct >= 5, volume24h >= 50, buyPrice >= 500
  assert.equal(
    matchesWikiList(
      makeItem({ change24hPct: 6.2, volume24h: 100, buyPrice: 1_000 }),
      'spikes',
      emptyWatch
    ),
    true
  );
  assert.equal(
    matchesWikiList(
      makeItem({ change24hPct: 4.9, volume24h: 100, buyPrice: 1_000 }),
      'spikes',
      emptyWatch
    ),
    false
  );

  // stable_flips: netMargin > 0, vol1h >= 50, vol24h >= 1000, |change24hPct| <= 2.5, roi 0.5..6
  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 200, volume1h: 120, volume24h: 3_000, change24hPct: 1.2, roiPct: 2.5 }),
      'stable_flips',
      emptyWatch
    ),
    true
  );
  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 200, volume1h: 120, volume24h: 3_000, change24hPct: 4.0, roiPct: 2.5 }),
      'stable_flips',
      emptyWatch
    ),
    false
  );

  // volume_spike: netMargin > 0, vol1h >= 50, expectedHourlyVol >= 10, vol1h >= 2 * (vol24h / 24)
  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 100, volume1h: 120, volume24h: 960 }), // expected 40/h -> 3x
      'volume_spike',
      emptyWatch
    ),
    true
  );
  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 100, volume1h: 60, volume24h: 960 }), // expected 40/h -> 1.5x
      'volume_spike',
      emptyWatch
    ),
    false
  );

  // oversold_dip: vol24h >= 100, change24hPct <= -5, buyPrice <= avgLow24h * 0.97
  assert.equal(
    matchesWikiList(
      makeItem({ volume24h: 300, change24hPct: -6.5, avgLow24h: 10_000, buyPrice: 9_650 }),
      'oversold_dip',
      emptyWatch
    ),
    true
  );
  assert.equal(
    matchesWikiList(
      makeItem({ volume24h: 300, change24hPct: -6.5, avgLow24h: 10_000, buyPrice: 9_850 }),
      'oversold_dip',
      emptyWatch
    ),
    false
  );

  // momentum_recovery: netMargin > 0, vol1h >= 20, change24hPct <= -2, sellPrice >= avgHigh24h * 1.01
  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 150, volume1h: 30, change24hPct: -3.0, avgHigh24h: 10_000, sellPrice: 10_200 }),
      'momentum_recovery',
      emptyWatch
    ),
    true
  );
  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 150, volume1h: 30, change24hPct: -1.0, avgHigh24h: 10_000, sellPrice: 10_200 }),
      'momentum_recovery',
      emptyWatch
    ),
    false
  );

  // low_volatility: netMargin > 0, score >= 60, vol24h >= 2000, |change24hPct| <= 1.5, spreadPct <= 5
  assert.equal(
    matchesWikiList(
      makeItem({
        netMargin: 150,
        score: 75,
        volume24h: 5_000,
        change24hPct: -0.8,
        buyPrice: 10_000,
        sellPrice: 10_400,
      }),
      'low_volatility',
      emptyWatch
    ),
    true
  );
  assert.equal(
    matchesWikiList(
      makeItem({
        netMargin: 150,
        score: 75,
        volume24h: 5_000,
        change24hPct: -0.8,
        buyPrice: 10_000,
        sellPrice: 11_200, // 12% spread > 5%
      }),
      'low_volatility',
      emptyWatch
    ),
    false
  );

  // volatile: netMargin > 0, 20 <= vol24h < 50_000, (|change24hPct| >= 6 || spreadPct >= 8)
  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 500, volume24h: 500, change24hPct: 7.5, buyPrice: 10_000, sellPrice: 10_500 }),
      'volatile',
      emptyWatch
    ),
    true
  );
  assert.equal(
    matchesWikiList(
      makeItem({ netMargin: 500, volume24h: 60_000, change24hPct: 7.5 }),
      'volatile',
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

test('buildNextSuggestions honours extra spec, minRoiPct and minVolume1h gates', () => {
  const thinButPositive = makeItem({
    id: 70,
    buyPrice: 1_000,
    sellPrice: 1_020,
    netMargin: 10,
    roiPct: 1,
    volume1h: 3,
    score: 60,
  });
  const solid = makeItem({
    id: 71,
    buyPrice: 50_000,
    sellPrice: 53_000,
    netMargin: 2_500,
    roiPct: 5,
    volume1h: 400,
    score: 80,
  });

  // minVolume1h floor drops thin items; Gielinor Gains-like 1% return floor drops sub-1% ROI.
  const byVolume = buildNextSuggestions([thinButPositive, solid], { minVolume1h: 50 });
  assert.deepEqual(byVolume.map((s) => s.item.id), [71]);

  const byRoi = buildNextSuggestions(
    [
      makeItem({ id: 80, buyPrice: 10_000, sellPrice: 10_050, netMargin: 50, roiPct: 0.5, volume1h: 100, score: 70 }),
      solid,
    ],
    { minRoiPct: 1 }
  );
  assert.deepEqual(byRoi.map((s) => s.item.id), [71]);

  // Extra spec (e.g. F2P risk profile) narrows eligibility without touching ranking rules.
  const f2p = buildNextSuggestions(
    [
      makeItem({ id: 90, members: false, netMargin: 100, roiPct: 4, volume1h: 500, score: 70 }),
      makeItem({ id: 91, members: true, netMargin: 100, roiPct: 4, volume1h: 500, score: 70 }),
    ],
    { spec: { members: 'f2p' } }
  );
  assert.deepEqual(f2p.map((s) => s.item.id), [90]);
});
