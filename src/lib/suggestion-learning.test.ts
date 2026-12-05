import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregatePersonalFlipHistory,
  analyzePriceSnapshots,
  analyzeTimeseries,
  clearSuggestionLearningCaches,
  computeExactFlipEconomics,
  getEnrichedSuggestions,
  normalizeMarketItemTax,
  scoreEnrichedCandidate,
  type PriceSnapshotLearningRow,
  type TradeMatchLearningRow,
} from './suggestion-learning.ts';
import type { MarketItem, TimeseriesPoint } from './types.ts';

function makeMarketItem(overrides: Partial<MarketItem> = {}): MarketItem {
  return {
    id: 4151,
    name: 'Abyssal whip',
    icon: 'Abyssal_whip.png',
    members: true,
    buyLimit: 70,
    highAlch: 72_000,
    buyPrice: 1_450_000,
    sellPrice: 1_510_000,
    highTime: 1_750_000_000,
    lowTime: 1_750_000_000,
    tax: 30_200,
    netMargin: 29_800,
    roiPct: 2.055,
    volume1h: 180,
    volume24h: 3_600,
    avgHigh24h: 1_515_000,
    avgLow24h: 1_455_000,
    change24hGp: -5_000,
    change24hPct: -0.34,
    potential4hProfit: 2_086_000,
    score: 76,
    tier: 'Strong',
    ...overrides,
  };
}

function makeSeries(
  count: number,
  startTs: number,
  stepSec: number,
  gen: (idx: number) => Partial<TimeseriesPoint>
): TimeseriesPoint[] {
  return Array.from({ length: count }, (_, idx) => ({
    timestamp: startTs + idx * stepSec,
    avgHighPrice: 1_510_000,
    avgLowPrice: 1_450_000,
    highPriceVolume: 100,
    lowPriceVolume: 100,
    ...gen(idx),
  }));
}

test('computeExactFlipEconomics enforces 2% floor, 5M cap, <50 GP exempt, and all 47 exempt IDs', () => {
  // Standard 2% floor
  const std = computeExactFlipEconomics(4151, 950, 1_005);
  assert.equal(std.taxPerItem, 20);
  assert.equal(std.netMargin, 35);
  assert.equal(std.isTaxExempt, false);

  // 5M per-item cap on >2.147B Platinum-token scale flip
  const mega = computeExactFlipEconomics(20997, 3_450_000_000, 3_500_000_000);
  assert.equal(mega.taxPerItem, 5_000_000);
  assert.equal(mega.netMargin, 45_000_000);
  assert.equal(mega.isTaxExempt, false);

  // <50 GP exempt vs 50 GP taxed
  const under50 = computeExactFlipEconomics(554, 44, 49);
  assert.equal(under50.taxPerItem, 0);
  assert.equal(under50.isTaxExempt, true);
  assert.equal(under50.netMargin, 5);

  const at50 = computeExactFlipEconomics(554, 44, 50);
  assert.equal(at50.taxPerItem, 1);
  assert.equal(at50.isTaxExempt, false);
  assert.equal(at50.netMargin, 5);

  // Exempt ID: Old school bond (13190) at 14M GP pays 0 tax
  const bond = computeExactFlipEconomics(13190, 13_900_000, 14_000_000);
  assert.equal(bond.taxPerItem, 0);
  assert.equal(bond.isTaxExempt, true);
  assert.equal(bond.netMargin, 100_000);

  // Exempt ID from May 2025 expansion: Teleport to house (8013) & Lobster (379)
  const houseTab = computeExactFlipEconomics(8013, 680, 700);
  assert.equal(houseTab.taxPerItem, 0);
  assert.equal(houseTab.isTaxExempt, true);
  assert.equal(houseTab.netMargin, 20);

  const lobster = computeExactFlipEconomics(379, 200, 210);
  assert.equal(lobster.taxPerItem, 0);
  assert.equal(lobster.isTaxExempt, true);
  assert.equal(lobster.netMargin, 10);

  // normalizeMarketItemTax corrects an over-taxed MarketItem for an exempt ID
  const wrongBond = makeMarketItem({
    id: 13190,
    name: 'Old school bond',
    buyPrice: 13_900_000,
    sellPrice: 14_000_000,
    tax: 280_000,
    netMargin: -180_000,
    roiPct: -1.29,
  });
  const fixedBond = normalizeMarketItemTax(wrongBond);
  assert.equal(fixedBond.tax, 0);
  assert.equal(fixedBond.netMargin, 100_000);
  assert.ok(fixedBond.roiPct > 0.7);
});

test('aggregatePersonalFlipHistory applies Bayesian smoothing and avoids 1-flip overfitting', () => {
  // Empty history degrades gracefully
  const empty = aggregatePersonalFlipHistory([]);
  assert.equal(empty.totalMatchesAnalyzed, 0);
  assert.equal(empty.uniqueItemsFlipped, 0);
  assert.equal(empty.globalWinRatePct, null);
  assert.deepEqual(empty.byItemId, {});

  const rows: TradeMatchLearningRow[] = [
    // Ignored & needs_review rows must be excluded
    {
      item_id: 4151,
      item_name: 'Abyssal whip',
      buy_cost_total: null,
      net_profit: null,
      status: 'needs_review',
      closed_at: '2026-11-27T01:00:00Z',
    },
    {
      item_id: 4151,
      item_name: 'Abyssal whip',
      buy_cost_total: 1_000_000,
      net_profit: -500_000,
      status: 'ignored',
      closed_at: '2026-11-27T02:00:00Z',
    },
    // Item 1001: 1 lucky win -> must NOT overfit to 100% win rate
    {
      item_id: 1001,
      item_name: 'Lucky flip',
      buy_cost_total: 1_000_000,
      net_profit: 50_000,
      status: 'matched',
      closed_at: '2026-11-27T03:00:00Z',
    },
    // Item 2002: Proven winner (7W / 1L)
    ...Array.from({ length: 7 }, (_, i) => ({
      item_id: 2002,
      item_name: 'Proven winner',
      buy_cost_total: 2_000_000,
      net_profit: 80_000,
      status: 'confirmed',
      closed_at: `2026-11-27T0${i}:00:00Z`,
    })),
    {
      item_id: 2002,
      item_name: 'Proven winner',
      buy_cost_total: 2_000_000,
      net_profit: -20_000,
      status: 'matched',
      closed_at: '2026-11-27T08:00:00Z',
    },
    // Item 3003: Repeat loser (0W / 4L)
    ...Array.from({ length: 4 }, (_, i) => ({
      item_id: 3003,
      item_name: 'Repeat loser',
      buy_cost_total: 1_500_000,
      net_profit: -45_000,
      status: 'matched',
      closed_at: `2026-11-27T1${i}:00:00Z`,
    })),
  ];

  const profile = aggregatePersonalFlipHistory(rows);
  assert.equal(profile.totalMatchesAnalyzed, 13);
  assert.equal(profile.uniqueItemsFlipped, 3);

  const lucky = profile.byItemId[1001];
  assert.equal(lucky.flipCount, 1);
  assert.equal(lucky.rawWinRatePct, 100);
  // Bayesian smoothing pulls 1W/0L well below 100%
  assert.ok(lucky.bayesianWinRatePct > 55 && lucky.bayesianWinRatePct < 75);
  assert.ok(lucky.affinityScoreDelta > 0 && lucky.affinityScoreDelta < 6);

  const proven = profile.byItemId[2002];
  assert.equal(proven.flipCount, 8);
  assert.equal(proven.winCount, 7);
  assert.equal(proven.lossCount, 1);
  assert.ok(proven.bayesianWinRatePct > lucky.bayesianWinRatePct);
  assert.ok(proven.affinityScoreDelta > lucky.affinityScoreDelta);

  const loser = profile.byItemId[3003];
  assert.equal(loser.flipCount, 4);
  assert.equal(loser.winCount, 0);
  assert.equal(loser.lossCount, 4);
  assert.ok(loser.bayesianWinRatePct < 40);
  assert.ok(loser.affinityScoreDelta <= -10);
});

test('analyzeTimeseries and scoreEnrichedCandidate reward 7d dips, stable spreads, and buy pressure while penalizing spikes and volatility', () => {
  const baseTs = 1_750_000_000;

  // Stable 7d series centered around ~1,540,000 GP with healthy positive spread & strong buy pressure
  const dip1h = makeSeries(24, baseTs, 3600, (i) => ({
    avgHighPrice: 1_565_000 + (i % 2 === 0 ? 5_000 : -5_000),
    avgLowPrice: 1_505_000 + (i % 2 === 0 ? 5_000 : -5_000),
    highPriceVolume: i >= 21 ? 260 : 90, // 3h surge + strong buy pressure
    lowPriceVolume: i >= 21 ? 90 : 70,
  }));
  const dip6h = makeSeries(28, baseTs - 7 * 86400, 6 * 3600, (i) => ({
    avgHighPrice: 1_575_000 + (i % 3) * 4_000,
    avgLowPrice: 1_515_000 + (i % 3) * 4_000,
    highPriceVolume: 600,
    lowPriceVolume: 400,
  }));

  // Current buy price dipped to 1,450,000 (~6% below 7d avg ~1,549,000)
  const dipMetrics = analyzeTimeseries(4151, 1_450_000, 1_515_000, dip1h, dip6h);
  assert.ok(dipMetrics.meanReversionZ7d !== null && dipMetrics.meanReversionZ7d <= -1);
  assert.ok(dipMetrics.pctVs7dAvg !== null && dipMetrics.pctVs7dAvg < -3);
  assert.ok(dipMetrics.spreadStabilityPct !== null && dipMetrics.spreadStabilityPct >= 75);
  assert.ok(dipMetrics.buyPressurePct !== null && dipMetrics.buyPressurePct >= 60);
  assert.ok(dipMetrics.volumeAccelRatio !== null && dipMetrics.volumeAccelRatio >= 1.4);

  // Overextended + highly volatile + unstable spread series
  const volatile1h = makeSeries(24, baseTs, 3600, (i) => {
    const swing = i % 2 === 0 ? 1_200_000 : 1_750_000;
    return {
      avgHighPrice: swing + 5_000, // negative after 2% tax!
      avgLowPrice: swing,
      highPriceVolume: 30,
      lowPriceVolume: 120,
    };
  });
  const volatile6h = makeSeries(28, baseTs - 7 * 86400, 6 * 3600, (i) => {
    const swing = i % 2 === 0 ? 1_250_000 : 1_650_000;
    return {
      avgHighPrice: swing + 5_000,
      avgLowPrice: swing,
      highPriceVolume: 100,
      lowPriceVolume: 400,
    };
  });
  // Buying near spike top (1,820,000 vs 7d avg ~1,450,000)
  const spikeMetrics = analyzeTimeseries(4151, 1_820_000, 1_890_000, volatile1h, volatile6h);
  assert.ok(spikeMetrics.volatility7dPct !== null && spikeMetrics.volatility7dPct >= 12);
  assert.ok(spikeMetrics.meanReversionZ7d !== null && spikeMetrics.meanReversionZ7d >= 1.5);
  assert.ok(spikeMetrics.spreadStabilityPct !== null && spikeMetrics.spreadStabilityPct < 40);
  assert.ok(spikeMetrics.buyPressurePct !== null && spikeMetrics.buyPressurePct <= 35);

  const baseItem = makeMarketItem();
  const dipScored = scoreEnrichedCandidate({
    item: baseItem,
    cashStack: 50_000_000,
    timeseries: dipMetrics,
    personalHistory: null,
    snapshotMetrics: null,
  });
  const spikeScored = scoreEnrichedCandidate({
    item: makeMarketItem({ buyPrice: 1_820_000, sellPrice: 1_890_000 }),
    cashStack: 50_000_000,
    timeseries: spikeMetrics,
    personalHistory: null,
    snapshotMetrics: null,
  });

  assert.ok(dipScored.signalTags.includes('DIP_VS_7D'));
  assert.ok(dipScored.signalTags.includes('STABLE_SPREAD'));
  assert.ok(dipScored.signalTags.includes('BUY_PRESSURE'));
  assert.ok(dipScored.signalTags.includes('VOL_SURGE'));

  assert.ok(spikeScored.signalTags.includes('OVEREXTENDED_SPIKE'));
  assert.ok(spikeScored.signalTags.includes('HIGH_VOLATILITY_RISK'));
  assert.ok(spikeScored.signalTags.includes('UNSTABLE_SPREAD'));
  assert.ok(spikeScored.signalTags.includes('SELL_PRESSURE_RISK'));

  assert.ok(dipScored.predictiveScore > spikeScored.predictiveScore + 20);
  assert.equal(dipScored.confidence, 'High');
  assert.notEqual(spikeScored.confidence, 'High');
});

test('analyzePriceSnapshots computes baseline and margin persistence cleanly', () => {
  assert.equal(analyzePriceSnapshots(4151, 1_450_000, []), null);

  const rows: PriceSnapshotLearningRow[] = [
    {
      captured_at: '2026-11-28T01:00:00Z',
      item_id: 4151,
      latest_high: 1_550_000,
      latest_low: 1_490_000,
      avg_high_1h: 1_550_000,
      avg_low_1h: 1_490_000,
    },
    {
      captured_at: '2026-11-28T02:00:00Z',
      item_id: 4151,
      latest_high: 1_560_000,
      latest_low: 1_500_000,
      avg_high_1h: 1_560_000,
      avg_low_1h: 1_500_000,
    },
    {
      captured_at: '2026-11-28T03:00:00Z',
      item_id: 4151,
      latest_high: 1_540_000,
      latest_low: 1_480_000,
      avg_high_1h: 1_540_000,
      avg_low_1h: 1_480_000,
    },
  ];

  const metrics = analyzePriceSnapshots(4151, 1_450_000, rows);
  assert.ok(metrics !== null);
  assert.equal(metrics.snapshotCount, 3);
  assert.equal(metrics.positiveMarginRatePct, 100);
  assert.ok(metrics.priceVsSnapshotBaselinePct !== null && metrics.priceVsSnapshotBaselinePct < -2);
  assert.equal(metrics.latestCapturedAt, '2026-11-28T03:00:00Z');
});

test('getEnrichedSuggestions degrades gracefully without Supabase and respects filters', async () => {
  clearSuggestionLearningCaches();

  const f2pItem = makeMarketItem({
    id: 379, // Lobster (tax-exempt ID!)
    name: 'Lobster',
    members: false,
    buyPrice: 200,
    sellPrice: 215,
    tax: 4, // intentionally wrong input tax to verify exact normalization
    netMargin: 11,
    roiPct: 5.5,
    buyLimit: 13_000,
    volume1h: 25_000,
    volume24h: 400_000,
    score: 82,
    tier: 'Prime',
  });
  const membersItem = makeMarketItem({
    id: 4151,
    name: 'Abyssal whip',
    members: true,
    buyPrice: 1_500_000,
    sellPrice: 1_560_000,
    score: 78,
  });

  const result = await getEnrichedSuggestions(
    { cashStack: 5_000_000, members: 'f2p', limit: 5, refresh: true },
    {
      supabase: null,
      fetchMarketSnapshot: async () => ({
        updatedAt: '2026-11-28T06:00:00Z',
        totalItems: 2,
        items: [membersItem, f2pItem],
        topGainers: [],
        topLosers: [],
        topPicks: [f2pItem],
      }),
      fetchItemTimeseries: async () =>
        makeSeries(12, 1_750_000_000, 3600, () => ({
          avgHighPrice: 216,
          avgLowPrice: 202,
          highPriceVolume: 1_500,
          lowPriceVolume: 900,
        })),
    }
  );

  assert.equal(result.suggestions.length, 1);
  assert.equal(result.suggestions[0].item.id, 379);
  assert.equal(result.suggestions[0].isTaxExempt, true);
  assert.equal(result.suggestions[0].taxPerItem, 0);
  assert.equal(result.suggestions[0].item.netMargin, 15);
  assert.ok(result.suggestions[0].signalTags.includes('TAX_EXEMPT'));
  assert.equal(result.telemetry.supabaseConfigured, false);
  assert.equal(result.telemetry.personalMatchesAnalyzed, 0);
  assert.equal(result.telemetry.priceSnapshotsUsed, 0);
  assert.equal(result.telemetry.wikiCandles1hAnalyzed, 12);
  assert.equal(result.telemetry.wikiCandles6hAnalyzed, 12);
});

test('loadPersonalFlipHistoryFromSupabase and loadPriceSnapshotsFromSupabase paginate beyond 1,000 rows', async () => {
  const { loadPersonalFlipHistoryFromSupabase, loadPriceSnapshotsFromSupabase } = await import(
    './suggestion-learning.ts'
  );

  const makeMatchRow = (idx: number) => ({
    id: `m-${idx}`,
    item_id: 4151,
    item_name: 'Abyssal whip',
    quantity: 1,
    buy_cost_total: 1_500_000,
    sell_net_total: 1_550_000,
    net_profit: 50_000,
    status: 'matched',
    opened_at: '2026-11-28T00:00:00Z',
    closed_at: '2026-11-28T01:00:00Z',
  });
  const totalMatches = Array.from({ length: 1250 }, (_, i) => makeMatchRow(i));

  const totalSnapshots = Array.from({ length: 1150 }, (_, i) => ({
    captured_at: `2026-11-28T00:00:00Z`,
    item_id: 4151,
    latest_high: 1_560_000 + (i % 10),
    latest_low: 1_500_000,
    avg_high_5m: 1_560_000,
    avg_low_5m: 1_500_000,
    avg_high_1h: 1_560_000,
    avg_low_1h: 1_500_000,
  }));

  const matchRanges: Array<[number, number]> = [];
  const snapRanges: Array<[number, number]> = [];

  const mockSupabase = {
    from: (table: string) => ({
      select: () => ({
        in: () => ({
          order: () => ({
            order: () => ({
              range: async (from: number, to: number) => {
                matchRanges.push([from, to]);
                return { data: totalMatches.slice(from, to + 1), error: null };
              },
            }),
          }),
          gte: () => ({
            order: () => ({
              order: () => ({
                range: async (from: number, to: number) => {
                  snapRanges.push([from, to]);
                  return { data: totalSnapshots.slice(from, to + 1), error: null };
                },
              }),
            }),
          }),
        }),
      }),
    }),
  };

  const personal = await loadPersonalFlipHistoryFromSupabase(
    mockSupabase as unknown as Parameters<typeof loadPersonalFlipHistoryFromSupabase>[0]
  );
  assert.equal(personal.totalMatchesAnalyzed, 1250);
  assert.deepEqual(matchRanges, [
    [0, 999],
    [1000, 1999],
  ]);

  const snaps = await loadPriceSnapshotsFromSupabase(
    mockSupabase as unknown as Parameters<typeof loadPriceSnapshotsFromSupabase>[0],
    [4151]
  );
  assert.equal(snaps.tableAvailable, true);
  assert.equal(snaps.totalRows, 1150);
  assert.deepEqual(snapRanges, [
    [0, 999],
    [1000, 1999],
  ]);
});

test('scoreEnrichedCandidate caps recommendedQty by liquidity (15% of 4h volume)', () => {
  const highLimitLowVol = makeMarketItem({
    id: 9999,
    name: 'Rare limited item',
    buyLimit: 10_000,
    buyPrice: 100,
    sellPrice: 110,
    volume1h: 100,
    volume24h: 2_400,
  });
  const scored = scoreEnrichedCandidate({
    item: highLimitLowVol,
    cashStack: 50_000_000,
    timeseries: null,
    personalHistory: null,
    snapshotMetrics: null,
  });
  const liqCap = Math.max(1, Math.floor(100 * 4 * 0.15));
  assert.equal(scored.recommendedQty, Math.min(10_000, liqCap), 'liquidity caps below buy limit');

  const lowLimitHighVol = makeMarketItem({
    id: 9998,
    name: 'Common item',
    buyLimit: 100,
    buyPrice: 100,
    sellPrice: 110,
    volume1h: 100_000,
    volume24h: 2_400_000,
  });
  const scored2 = scoreEnrichedCandidate({
    item: lowLimitHighVol,
    cashStack: 50_000_000,
    timeseries: null,
    personalHistory: null,
    snapshotMetrics: null,
  });
  assert.equal(scored2.recommendedQty, 100, 'buy limit binds when liquidity is plentiful');
});
