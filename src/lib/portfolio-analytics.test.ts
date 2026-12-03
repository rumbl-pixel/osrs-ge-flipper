import test from 'node:test';
import assert from 'node:assert/strict';
import type { LedgerMatchItem, LedgerOpenBuyItem } from './ledger-summary.ts';
import {
  buildCumulativeProfitSeries,
  buildIconLookup,
  buildTradingActivityHeatmap,
  classifyOsrsItemCategory,
  computePortfolioKpis,
  computeRecentFlips,
  computeSpendByCategory,
  computeTopItemsByProfit,
  filterMatchesByTimeframe,
  formatRelativeTime,
  timeframeToChartRange,
} from './portfolio-analytics.ts';

function makeMatch(overrides: Partial<LedgerMatchItem> = {}): LedgerMatchItem {
  return {
    id: 'm-1',
    accountName: 'r umbl',
    itemId: 565,
    itemName: 'Blood rune',
    buyTransactionId: 'b-1',
    sellTransactionId: 's-1',
    quantity: 1000,
    buyCostTotal: 200_000,
    sellGrossTotal: 220_000,
    taxTotal: 4_400,
    sellNetTotal: 215_600,
    netProfit: 15_600,
    status: 'matched',
    reviewReason: null,
    openedAt: '2026-12-01T10:00:00Z',
    closedAt: '2026-12-01T12:00:00Z',
    resolvedAt: null,
    ...overrides,
  };
}

function makeOpenBuy(overrides: Partial<LedgerOpenBuyItem> = {}): LedgerOpenBuyItem {
  return {
    id: 'ob-1',
    accountName: 'r umbl',
    itemId: 4151,
    itemName: 'Abyssal whip',
    quantity: 2,
    remainingQty: 2,
    unitPrice: 1_500_000,
    netTotal: 3_000_000,
    occurredAt: '2026-12-02T09:00:00Z',
    ...overrides,
  };
}

test('classifyOsrsItemCategory accurately disambiguates overlapping OSRS item names', () => {
  assert.equal(classifyOsrsItemCategory('Blood rune'), 'Runes');
  assert.equal(classifyOsrsItemCategory('Nature rune'), 'Runes');
  assert.equal(classifyOsrsItemCategory('Pure essence'), 'Runes');

  // "Rune ..." gear/ammo/metal must NOT be misclassified as Runes
  assert.equal(classifyOsrsItemCategory('Rune arrow'), 'Arrows');
  assert.equal(classifyOsrsItemCategory('Dragon arrowtips'), 'Arrows');
  assert.equal(classifyOsrsItemCategory('Rune bolts'), 'Bolts');
  assert.equal(classifyOsrsItemCategory('Ruby dragon bolts (e)'), 'Bolts');
  assert.equal(classifyOsrsItemCategory('Runite bar'), 'Bars');
  assert.equal(classifyOsrsItemCategory('Rune bar'), 'Bars');
  assert.equal(classifyOsrsItemCategory('Runite ore'), 'Ores');
  assert.equal(classifyOsrsItemCategory('Coal'), 'Ores');
  assert.equal(classifyOsrsItemCategory('Rune platebody'), 'PvM / Gear');
  assert.equal(classifyOsrsItemCategory('Abyssal whip'), 'PvM / Gear');
  assert.equal(classifyOsrsItemCategory('Bandos tassets'), 'PvM / Gear');

  assert.equal(classifyOsrsItemCategory('Grimy ranarr weed'), 'Herblore');
  assert.equal(classifyOsrsItemCategory('Saradomin brew(4)'), 'Herblore');
  assert.equal(classifyOsrsItemCategory('Super restore(4)'), 'Herblore');
  assert.equal(classifyOsrsItemCategory('Ranarr potion (unf)'), 'Herblore');

  assert.equal(classifyOsrsItemCategory('Magic logs'), 'Fletching');
  assert.equal(classifyOsrsItemCategory('Yew longbow (u)'), 'Fletching');
  assert.equal(classifyOsrsItemCategory('Arrow shaft'), 'Fletching');
  assert.equal(classifyOsrsItemCategory('Dragon dart tip'), 'Fletching');

  assert.equal(classifyOsrsItemCategory('Anglerfish'), 'Supplies');
  assert.equal(classifyOsrsItemCategory('Dragon bones'), 'Supplies');
  assert.equal(classifyOsrsItemCategory('Cannonball'), 'Supplies');
  assert.equal(classifyOsrsItemCategory("Zulrah's scales"), 'Supplies');

  assert.equal(classifyOsrsItemCategory('Old school bond'), 'Other');
  assert.equal(classifyOsrsItemCategory(''), 'Other');
});

test('filterMatchesByTimeframe filters 7D, 30D, 90D, and ALL while excluding non-completed matches', () => {
  const nowMs = Date.parse('2026-12-03T12:00:00Z');
  const matches: LedgerMatchItem[] = [
    makeMatch({ id: 'd2', closedAt: '2026-12-01T12:00:00Z', status: 'matched' }),
    makeMatch({ id: 'd15', closedAt: '2026-11-18T12:00:00Z', status: 'confirmed' }),
    makeMatch({ id: 'd60', closedAt: '2026-10-04T12:00:00Z', status: 'matched' }),
    makeMatch({ id: 'd120', closedAt: '2026-08-05T12:00:00Z', status: 'matched' }),
    makeMatch({ id: 'review', closedAt: '2026-12-02T12:00:00Z', status: 'needs_review' }),
    makeMatch({ id: 'ignored', closedAt: '2026-12-02T12:00:00Z', status: 'ignored' }),
  ];

  assert.deepEqual(
    filterMatchesByTimeframe(matches, '7D', nowMs).map((m) => m.id),
    ['d2']
  );
  assert.deepEqual(
    filterMatchesByTimeframe(matches, '30D', nowMs).map((m) => m.id),
    ['d2', 'd15']
  );
  assert.deepEqual(
    filterMatchesByTimeframe(matches, '90D', nowMs).map((m) => m.id),
    ['d2', 'd15', 'd60']
  );
  assert.deepEqual(
    filterMatchesByTimeframe(matches, 'ALL', nowMs).map((m) => m.id),
    ['d2', 'd15', 'd60', 'd120']
  );
  assert.equal(timeframeToChartRange('7D'), '1W');
  assert.equal(timeframeToChartRange('30D'), '1M');
  assert.equal(timeframeToChartRange('90D'), 'ALL');
  assert.equal(timeframeToChartRange('ALL'), 'ALL');
});

test('computePortfolioKpis calculates invested, profit, tax, hit rate, ROI, and open capital cleanly', () => {
  const matches: LedgerMatchItem[] = [
    makeMatch({ id: '1', buyCostTotal: 1_000_000, taxTotal: 22_000, netProfit: 100_000 }),
    makeMatch({ id: '2', buyCostTotal: 2_000_000, taxTotal: 42_000, netProfit: 150_000, status: 'confirmed' }),
    makeMatch({ id: '3', buyCostTotal: 1_000_000, taxTotal: 19_000, netProfit: -50_000 }),
    makeMatch({ id: '4', buyCostTotal: null, taxTotal: 10_000, netProfit: null, status: 'needs_review' }),
  ];
  const openBuys = [
    makeOpenBuy({ id: 'ob-1', remainingQty: 2, unitPrice: 1_500_000 }),
    makeOpenBuy({ id: 'ob-2', remainingQty: 1_000, unitPrice: 200 }),
  ];

  const kpis = computePortfolioKpis(matches, openBuys);
  assert.equal(kpis.investedGp, 4_000_000);
  assert.equal(kpis.profitGp, 200_000);
  assert.equal(kpis.taxPaidGp, 83_000);
  assert.equal(kpis.flipCount, 3);
  assert.equal(kpis.winCount, 2);
  assert.equal(kpis.lossCount, 1);
  assert.equal(kpis.breakevenCount, 0);
  assert.ok(kpis.hitRatePct !== null && Math.abs(kpis.hitRatePct - (2 / 3) * 100) < 1e-9);
  assert.equal(kpis.roiPct, 5);
  assert.equal(kpis.openPositionsCount, 2);
  assert.equal(kpis.openCapitalGp, 3_200_000);

  // Empty edge case: no NaN, null percentages
  const empty = computePortfolioKpis([], []);
  assert.equal(empty.investedGp, 0);
  assert.equal(empty.profitGp, 0);
  assert.equal(empty.taxPaidGp, 0);
  assert.equal(empty.hitRatePct, null);
  assert.equal(empty.roiPct, null);
});

test('buildCumulativeProfitSeries produces continuous daily and hourly cumulative curves', () => {
  const nowMs = Date.parse('2026-12-03T15:30:00Z');
  const matches: LedgerMatchItem[] = [
    makeMatch({ id: '1', closedAt: '2026-12-01T10:00:00Z', netProfit: 100_000 }),
    makeMatch({ id: '2', closedAt: '2026-12-01T18:00:00Z', netProfit: 50_000 }),
    makeMatch({ id: '3', closedAt: '2026-12-03T12:15:00Z', netProfit: -20_000 }),
    makeMatch({ id: '4', closedAt: '2026-12-03T14:45:00Z', netProfit: 70_000 }),
  ];

  const weekSeries = buildCumulativeProfitSeries(matches, '1W', nowMs);
  assert.equal(weekSeries.length, 3); // Dec 1, Dec 2 (0 profit), Dec 3
  assert.equal(weekSeries[0].bucketKey, '2026-12-01');
  assert.equal(weekSeries[0].periodProfit, 150_000);
  assert.equal(weekSeries[0].cumulativeProfit, 150_000);
  assert.equal(weekSeries[0].flipCount, 2);

  assert.equal(weekSeries[1].bucketKey, '2026-12-02');
  assert.equal(weekSeries[1].periodProfit, 0);
  assert.equal(weekSeries[1].cumulativeProfit, 150_000);
  assert.equal(weekSeries[1].flipCount, 0);

  assert.equal(weekSeries[2].bucketKey, '2026-12-03');
  assert.equal(weekSeries[2].periodProfit, 50_000);
  assert.equal(weekSeries[2].cumulativeProfit, 200_000);
  assert.equal(weekSeries[2].flipCount, 2);

  // 1D hourly series should only include Dec 3 trades within last 24h
  const daySeries = buildCumulativeProfitSeries(matches, '1D', nowMs);
  assert.equal(daySeries.length, 4); // 12:00, 13:00, 14:00, 15:00
  assert.equal(daySeries[0].label, '12:00');
  assert.equal(daySeries[0].cumulativeProfit, -20_000);
  assert.equal(daySeries[2].label, '14:00');
  assert.equal(daySeries[2].cumulativeProfit, 50_000);
  assert.equal(daySeries[3].cumulativeProfit, 50_000);

  assert.deepEqual(buildCumulativeProfitSeries([], 'ALL', nowMs), []);
});

test('computeSpendByCategory aggregates spend totals and percentages sorted descending', () => {
  const matches: LedgerMatchItem[] = [
    makeMatch({ id: '1', itemName: 'Blood rune', buyCostTotal: 600_000, netProfit: 30_000 }),
    makeMatch({ id: '2', itemName: 'Abyssal whip', buyCostTotal: 300_000, netProfit: 20_000 }),
    makeMatch({ id: '3', itemName: 'Nature rune', buyCostTotal: 100_000, netProfit: 5_000 }),
  ];

  const spend = computeSpendByCategory(matches);
  assert.equal(spend.totalSpendGp, 1_000_000);
  assert.equal(spend.slices.length, 2);
  assert.equal(spend.slices[0].category, 'Runes');
  assert.equal(spend.slices[0].spendGp, 700_000);
  assert.equal(spend.slices[0].pct, 70);
  assert.equal(spend.slices[0].flipCount, 2);
  assert.equal(spend.slices[1].category, 'PvM / Gear');
  assert.equal(spend.slices[1].spendGp, 300_000);
  assert.equal(spend.slices[1].pct, 30);
});

test('buildTradingActivityHeatmap builds 13x7 Monday-aligned grid with intensity scaling', () => {
  // 2026-12-03 is a Thursday (dayOfWeek = 3 when Mon=0)
  const nowMs = Date.parse('2026-12-03T12:00:00Z');
  const matches: LedgerMatchItem[] = [
    makeMatch({ id: '1', closedAt: '2026-12-03T08:00:00Z', netProfit: 10_000 }),
    makeMatch({ id: '2', closedAt: '2026-12-03T09:00:00Z', netProfit: 20_000 }),
    makeMatch({ id: '3', closedAt: '2026-12-03T10:00:00Z', netProfit: 30_000 }),
    makeMatch({ id: '4', closedAt: '2026-12-03T11:00:00Z', netProfit: 40_000 }),
    makeMatch({ id: '5', closedAt: '2026-12-02T11:00:00Z', netProfit: -5_000 }),
  ];

  const grid = buildTradingActivityHeatmap(matches, nowMs, 13);
  assert.equal(grid.weeks.length, 13);
  for (const week of grid.weeks) {
    assert.equal(week.length, 7);
  }
  assert.equal(grid.totalFlips, 5);
  assert.equal(grid.activeDays, 2);
  assert.equal(grid.maxFlipsInDay, 4);
  assert.ok(grid.monthHeaders.length >= 2);

  const lastWeek = grid.weeks[12];
  // Wed = index 2 (1 flip out of max 4 -> intensity 1)
  assert.equal(lastWeek[2].dateKey, '2026-12-02');
  assert.equal(lastWeek[2].flipCount, 1);
  assert.equal(lastWeek[2].profitGp, -5_000);
  assert.equal(lastWeek[2].intensity, 1);
  assert.equal(lastWeek[2].isFuture, false);

  // Thu = index 3 (4 flips out of max 4 -> intensity 4)
  assert.equal(lastWeek[3].dateKey, '2026-12-03');
  assert.equal(lastWeek[3].flipCount, 4);
  assert.equal(lastWeek[3].profitGp, 100_000);
  assert.equal(lastWeek[3].intensity, 4);
  assert.equal(lastWeek[3].isFuture, false);

  // Fri = index 4 (future day in current week)
  assert.equal(lastWeek[4].dateKey, '2026-12-04');
  assert.equal(lastWeek[4].isFuture, true);
});

test('computeTopItemsByProfit aggregates by item, scales bar ratios, and resolves wiki icons', () => {
  const iconLookup = buildIconLookup([
    { id: 4151, icon: 'Abyssal whip.png' },
    { id: 565, icon: 'Blood rune.png' },
  ]);

  const matches: LedgerMatchItem[] = [
    makeMatch({ id: '1', itemId: 4151, itemName: 'Abyssal whip', buyCostTotal: 2_000_000, netProfit: 200_000 }),
    makeMatch({ id: '2', itemId: 4151, itemName: 'Abyssal whip', buyCostTotal: 2_000_000, netProfit: 300_000 }),
    makeMatch({ id: '3', itemId: 565, itemName: 'Blood rune', buyCostTotal: 1_000_000, netProfit: 250_000 }),
    makeMatch({ id: '4', itemId: 9999, itemName: 'Custom item', buyCostTotal: 500_000, netProfit: -25_000 }),
  ];

  const top = computeTopItemsByProfit(matches, iconLookup, 6);
  assert.equal(top.length, 3);
  assert.equal(top[0].itemName, 'Abyssal whip');
  assert.equal(top[0].totalProfit, 500_000);
  assert.equal(top[0].flipCount, 2);
  assert.equal(top[0].barRatio, 1);
  assert.equal(top[0].iconFile, 'Abyssal whip.png');

  assert.equal(top[1].itemName, 'Blood rune');
  assert.equal(top[1].totalProfit, 250_000);
  assert.equal(top[1].barRatio, 0.5);

  assert.equal(top[2].itemName, 'Custom item');
  assert.equal(top[2].totalProfit, -25_000);
  assert.equal(top[2].barRatio, 0);
  assert.equal(top[2].iconFile, 'Custom item.png');
});

test('computeRecentFlips sorts newest-first and formats relative timestamps accurately', () => {
  const nowMs = Date.parse('2026-12-03T12:00:00Z');
  const iconLookup = buildIconLookup([{ id: 565, icon: 'Blood rune.png' }]);

  const matches: LedgerMatchItem[] = [
    makeMatch({ id: 'old', itemId: 565, itemName: 'Blood rune', closedAt: '2026-11-30T12:00:00Z', quantity: 5000, netProfit: 10_000 }),
    makeMatch({ id: 'newest', itemId: 4151, itemName: 'Abyssal whip', closedAt: '2026-12-03T11:55:00Z', quantity: 1, netProfit: 45_000 }),
    makeMatch({ id: 'mid', itemId: 565, itemName: 'Blood rune', closedAt: '2026-12-03T09:00:00Z', quantity: 2000, netProfit: -8_000 }),
  ];

  const recent = computeRecentFlips(matches, iconLookup, 2, nowMs);
  assert.equal(recent.length, 2);
  assert.equal(recent[0].id, 'newest');
  assert.equal(recent[0].relativeTime, '5m ago');
  assert.equal(recent[1].id, 'mid');
  assert.equal(recent[1].relativeTime, '3h ago');
  assert.equal(recent[1].iconFile, 'Blood rune.png');

  assert.equal(formatRelativeTime(nowMs - 20_000, nowMs), 'just now');
  assert.equal(formatRelativeTime(nowMs - 3 * 86_400_000, nowMs), '3d ago');
  assert.equal(formatRelativeTime(nowMs - 14 * 86_400_000, nowMs), '2w ago');
  assert.equal(formatRelativeTime(nowMs - 65 * 86_400_000, nowMs), '2mo ago');
});
