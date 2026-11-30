import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGeminiFlipPrompt,
  selectAiCandidates,
  verifyAiSuggestions,
} from './ai-advisor.ts';
import { scoreEnrichedCandidate } from './suggestion-learning.ts';
import type { MarketItem } from './types.ts';

function makeItem(overrides: Partial<MarketItem> & { id: number; name: string }): MarketItem {
  return {
    icon: `${overrides.name}.png`,
    members: true,
    buyLimit: 1000,
    highAlch: 1000,
    buyPrice: 10_000,
    sellPrice: 10_500,
    highTime: 1700000000,
    lowTime: 1700000000,
    tax: 210,
    netMargin: 290,
    roiPct: 2.9,
    volume1h: 500,
    volume24h: 12_000,
    avgHigh24h: 10_450,
    avgLow24h: 9_950,
    change24hGp: 50,
    change24hPct: 0.5,
    potential4hProfit: 290_000,
    score: 75,
    tier: 'Strong',
    ...overrides,
  };
}

test('selectAiCandidates filters by cashStack, members, and caps at 30 items', () => {
  const items: MarketItem[] = [
    makeItem({ id: 1, name: 'F2P Rune', members: false, buyPrice: 200, sellPrice: 210, netMargin: 6, roiPct: 3 }),
    makeItem({ id: 2, name: 'Expensive Mega Rare', members: true, buyPrice: 500_000_000, sellPrice: 505_000_000, netMargin: 0 }),
    makeItem({ id: 3, name: 'Over Budget', members: true, buyPrice: 20_000_000, sellPrice: 21_000_000, tax: 420_000, netMargin: 580_000, roiPct: 2.9 }),
    ...Array.from({ length: 40 }, (_, i) =>
      makeItem({
        id: 100 + i,
        name: `Candidate ${i}`,
        buyPrice: 100_000,
        sellPrice: 105_000,
        tax: 2_100,
        netMargin: 2_900,
        roiPct: 2.9,
      })
    ),
  ];

  const f2p = selectAiCandidates(items, {
    cashStack: 10_000_000,
    timeframe: '4h',
    riskProfile: 'balanced',
    members: 'f2p',
  });
  assert.equal(f2p.length, 1);
  assert.equal(f2p[0].id, 1);

  const all = selectAiCandidates(items, {
    cashStack: 10_000_000,
    timeframe: '4h',
    riskProfile: 'balanced',
    members: 'all',
  });
  assert.equal(all.length, 30);
  assert.ok(all.every((it) => it.buyPrice <= 10_000_000 && it.netMargin > 0));
});

test('verifyAiSuggestions drops hallucinated IDs, enforces 2% tax + 5M cap + 47 exempt IDs, and caps qty', () => {
  const megaItem = makeItem({
    id: 20997,
    name: 'Twisted bow',
    buyPrice: 3_450_000_000,
    sellPrice: 3_500_000_000,
    buyLimit: 8,
    tax: 5_000_000,
    netMargin: 45_000_000,
    roiPct: 1.3,
  });

  const liquidItem = makeItem({
    id: 565,
    name: 'Blood rune',
    buyPrice: 200,
    sellPrice: 210,
    buyLimit: 25_000,
    tax: 4,
    netMargin: 6,
    roiPct: 3.0,
  });

  const exemptBond = makeItem({
    id: 13190,
    name: 'Old school bond',
    buyPrice: 14_000_000,
    sellPrice: 14_120_000,
    buyLimit: 10,
    tax: 282_400, // stale/wrong tax before exact exempt check
    netMargin: -162_400,
    roiPct: -1.16,
  });

  const candidateMap = new Map<number, MarketItem>([
    [megaItem.id, megaItem],
    [liquidItem.id, liquidItem],
    [exemptBond.id, exemptBond],
  ]);

  const verified = verifyAiSuggestions(
    [
      // Hallucinated ID should be dropped
      {
        itemId: 999999,
        targetBuy: 100,
        targetSell: 200,
        recommendedQty: 10,
        confidence: 'High',
        whyNow: 'Fake item',
        riskWarning: 'None',
      },
      // Platinum-token scale flip (> 2.147B) with inflated qty
      {
        itemId: 20997,
        targetBuy: 3_450_000_000,
        targetSell: 3_500_000_000,
        recommendedQty: 50,
        confidence: 'High',
        whyNow: 'High spread',
        riskWarning: 'Slow fills',
      },
      // Liquid item capped by 4h buy limit (25,000)
      {
        itemId: 565,
        targetBuy: 200,
        targetSell: 210,
        recommendedQty: 1_000_000,
        confidence: 'Medium',
        whyNow: 'Steady rune demand',
        riskWarning: 'Tight margin',
      },
      // Tax-exempt Old school bond (13190): must have 0 tax and 120k net margin!
      {
        itemId: 13190,
        targetBuy: 14_000_000,
        targetSell: 14_120_000,
        recommendedQty: 5,
        confidence: 'High',
        whyNow: 'Tax-exempt bond spread',
        riskWarning: 'Event price swings',
      },
    ],
    candidateMap,
    { cashStack: 4_000_000_000, timeframe: '4h' }
  );

  assert.equal(verified.length, 3);

  // Mega item: qty capped at 1 by 4B cash stack, tax capped at 5M
  assert.equal(verified[0].itemId, 20997);
  assert.equal(verified[0].recommendedQty, 1);
  assert.equal(verified[0].taxPerItem, 5_000_000);
  assert.equal(verified[0].netMarginPerItem, 45_000_000);
  assert.equal(verified[0].estimatedTotalProfit, 45_000_000);

  // Liquid item: qty capped at 25,000 buy limit
  assert.equal(verified[1].itemId, 565);
  assert.equal(verified[1].recommendedQty, 25_000);
  assert.equal(verified[1].taxPerItem, 4);
  assert.equal(verified[1].netMarginPerItem, 6);
  assert.equal(verified[1].estimatedTotalProfit, 150_000);

  // Tax-exempt Old school bond: 0 tax, full 120,000 margin per item
  assert.equal(verified[2].itemId, 13190);
  assert.equal(verified[2].taxPerItem, 0);
  assert.equal(verified[2].netMarginPerItem, 120_000);
  assert.equal(verified[2].estimatedTotalProfit, 600_000);
});

test('buildGeminiFlipPrompt embeds multi-timeframe Wiki signals and personal trade history', () => {
  const whip = makeItem({
    id: 4151,
    name: 'Abyssal whip',
    buyPrice: 1_450_000,
    sellPrice: 1_510_000,
    tax: 30_200,
    netMargin: 29_800,
    roiPct: 2.05,
  });

  const enriched = scoreEnrichedCandidate({
    item: whip,
    cashStack: 50_000_000,
    timeseries: {
      candles1h: 24,
      candles6h: 28,
      avgMid24h: 1_490_000,
      volatility24hPct: 1.8,
      meanReversionZ24h: -1.1,
      avgMid7d: 1_530_000,
      volatility7dPct: 3.2,
      meanReversionZ7d: -1.65,
      pctVs7dAvg: -5.23,
      spreadStabilityPct: 86,
      positiveSpreadCandles: 22,
      totalSpreadCandles: 24,
      medianSpreadGp: 28_500,
      buyPressurePct: 64.5,
      volumeAccelRatio: 1.75,
    },
    personalHistory: {
      itemId: 4151,
      itemName: 'Abyssal whip',
      flipCount: 6,
      winCount: 5,
      lossCount: 1,
      breakevenCount: 0,
      rawWinRatePct: 83.3,
      bayesianWinRatePct: 72,
      totalRealizedProfit: 410_000,
      avgProfitPerFlip: 68_333,
      avgRoiPct: 2.4,
      lastFlippedAt: '2026-11-27T10:00:00Z',
      affinityScoreDelta: 7.4,
    },
    snapshotMetrics: null,
  });

  const promptJson = buildGeminiFlipPrompt(
    [whip],
    {
      cashStack: 50_000_000,
      timeframe: '4h',
      riskProfile: 'balanced',
      members: 'all',
    },
    {
      byItemId: new Map([[whip.id, enriched]]),
      personalSummary: {
        totalMatches: 25,
        uniqueItems: 9,
        globalWinRatePct: 72,
        totalRealizedProfit: 4_250_000,
      },
      telemetry: {
        wikiCandles1hAnalyzed: 240,
        wikiCandles6hAnalyzed: 280,
        wikiItemsEnriched: 10,
        personalMatchesAnalyzed: 25,
        personalUniqueItems: 9,
        personalGlobalWinRatePct: 72,
        priceSnapshotsUsed: 120,
        priceSnapshotsTableAvailable: true,
        supabaseConfigured: true,
        cacheStatus: 'MISS',
        generatedAt: '2026-11-28T06:00:00Z',
      },
    }
  );

  const parsed = JSON.parse(promptJson);
  assert.equal(parsed.personalTrackRecord.completedFlips, 25);
  assert.equal(parsed.dataFeeds.wikiCandles1h, 240);
  assert.equal(parsed.candidates[0].meanReversionZ7d, -1.65);
  assert.equal(parsed.candidates[0].spreadStabilityPct, 86);
  assert.equal(parsed.candidates[0].buyPressurePct, 64.5);
  assert.equal(parsed.candidates[0].personalHistory.wins, 5);
  assert.equal(parsed.candidates[0].personalHistory.bayesianWinRatePct, 72);
  assert.ok(parsed.candidates[0].signalTags.includes('PROVEN_WINNER'));
  assert.ok(parsed.candidates[0].signalTags.includes('DIP_VS_7D'));
});
