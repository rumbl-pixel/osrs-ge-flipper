import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBookkeepingMatchesResponse,
  calculateFlipMarginPct,
  computeLedgerSummaries,
  createEmptyAccountSummary,
  type LedgerMatchItem,
  type LedgerOpenBuyItem,
} from './ledger-summary.ts';

function makeMatch(overrides: Partial<LedgerMatchItem> = {}): LedgerMatchItem {
  return {
    id: 'm-1',
    accountName: 'Zezima',
    itemId: 4151,
    itemName: 'Abyssal whip',
    buyTransactionId: 'b-1',
    sellTransactionId: 's-1',
    quantity: 1,
    buyCostTotal: 1_000_000,
    sellGrossTotal: 1_100_000,
    taxTotal: 22_000,
    sellNetTotal: 1_078_000,
    netProfit: 78_000,
    status: 'matched',
    reviewReason: null,
    openedAt: '2026-11-28T01:00:00Z',
    closedAt: '2026-11-28T02:00:00Z',
    resolvedAt: null,
    ...overrides,
  };
}

function makeOpenBuy(overrides: Partial<LedgerOpenBuyItem> = {}): LedgerOpenBuyItem {
  return {
    id: 'ob-1',
    accountName: 'Zezima',
    itemId: 565,
    itemName: 'Blood rune',
    quantity: 10_000,
    remainingQty: 10_000,
    unitPrice: 200,
    netTotal: 2_000_000,
    occurredAt: '2026-11-28T01:30:00Z',
    ...overrides,
  };
}

test('computeLedgerSummaries aggregates multi-account P&L, margin %, win rate, review & ignored counts', () => {
  const matches: LedgerMatchItem[] = [
    // Main account: 2 wins, 1 breakeven (0 profit), 1 needs_review, 1 ignored
    makeMatch({
      id: '1',
      accountName: 'MainAcc',
      buyCostTotal: 2_000_000,
      sellNetTotal: 2_200_000,
      taxTotal: 44_000,
      netProfit: 200_000,
      status: 'matched',
    }),
    makeMatch({
      id: '2',
      accountName: 'MainAcc',
      buyCostTotal: 3_000_000,
      sellNetTotal: 3_150_000,
      taxTotal: 63_000,
      netProfit: 150_000,
      status: 'confirmed',
    }),
    makeMatch({
      id: '3',
      accountName: 'MainAcc',
      buyCostTotal: 500_000,
      sellNetTotal: 500_000,
      taxTotal: 10_000,
      netProfit: 0,
      status: 'matched',
    }),
    makeMatch({
      id: '4',
      accountName: 'MainAcc',
      buyCostTotal: null,
      sellNetTotal: 900_000,
      taxTotal: 18_000,
      netProfit: null,
      status: 'needs_review',
    }),
    makeMatch({
      id: '5',
      accountName: 'MainAcc',
      buyCostTotal: null,
      sellNetTotal: 100_000,
      taxTotal: 2_000,
      netProfit: null,
      status: 'ignored',
    }),
    // Alt account: 1 win, 1 loss
    makeMatch({
      id: '6',
      accountName: 'AltAcc',
      buyCostTotal: 1_000_000,
      sellNetTotal: 1_100_000,
      taxTotal: 22_000,
      netProfit: 100_000,
      status: 'matched',
    }),
    makeMatch({
      id: '7',
      accountName: 'AltAcc',
      buyCostTotal: 4_000_000,
      sellNetTotal: 3_800_000,
      taxTotal: 76_000,
      netProfit: -200_000,
      status: 'matched',
    }),
  ];

  // Include a third account that only has open buys (no matches yet)
  const { totalSummary, accountSummaries } = computeLedgerSummaries(matches, [
    'MainAcc',
    'AltAcc',
    'Skiller',
  ]);

  assert.equal(accountSummaries.length, 3);
  assert.deepEqual(
    accountSummaries.map((a) => a.accountName),
    ['AltAcc', 'MainAcc', 'Skiller']
  );

  // AltAcc: profit = -100_000, buyCost = 5_000_000 => margin = -2%
  const alt = accountSummaries[0];
  assert.equal(alt.realizedProfit, -100_000);
  assert.equal(alt.totalBuyCost, 5_000_000);
  assert.equal(alt.totalSellNet, 4_900_000);
  assert.equal(alt.totalTaxPaid, 98_000);
  assert.equal(alt.matchedFlipsCount, 2);
  assert.equal(alt.winCount, 1);
  assert.equal(alt.lossCount, 1);
  assert.equal(alt.winRatePct, 50);
  assert.equal(alt.profitMarginPct, -2);
  assert.equal(alt.needsReviewCount, 0);
  assert.equal(alt.ignoredCount, 0);

  // MainAcc: profit = 350_000, buyCost = 5_500_000, 3 flips (2 wins, 0 losses, 1 breakeven)
  const main = accountSummaries[1];
  assert.equal(main.realizedProfit, 350_000);
  assert.equal(main.totalBuyCost, 5_500_000);
  assert.equal(main.totalSellNet, 5_850_000);
  assert.equal(main.totalTaxPaid, 117_000);
  assert.equal(main.matchedFlipsCount, 3);
  assert.equal(main.winCount, 2);
  assert.equal(main.lossCount, 0);
  assert.ok(Math.abs(main.winRatePct - (2 / 3) * 100) < 1e-9);
  assert.ok(Math.abs(main.profitMarginPct - (350_000 / 5_500_000) * 100) < 1e-9);
  assert.equal(main.needsReviewCount, 1);
  assert.equal(main.ignoredCount, 1);

  // Skiller: empty summary
  assert.deepEqual(accountSummaries[2], createEmptyAccountSummary('Skiller'));

  // Total across all accounts: profit = 250_000, buyCost = 10_500_000, flips = 5, wins = 3, losses = 1
  assert.equal(totalSummary.accountName, 'ALL');
  assert.equal(totalSummary.realizedProfit, 250_000);
  assert.equal(totalSummary.totalBuyCost, 10_500_000);
  assert.equal(totalSummary.totalSellNet, 10_750_000);
  assert.equal(totalSummary.totalTaxPaid, 215_000);
  assert.equal(totalSummary.matchedFlipsCount, 5);
  assert.equal(totalSummary.winCount, 3);
  assert.equal(totalSummary.lossCount, 1);
  assert.equal(totalSummary.winRatePct, 60);
  assert.ok(Math.abs(totalSummary.profitMarginPct - (250_000 / 10_500_000) * 100) < 1e-9);
  assert.equal(totalSummary.needsReviewCount, 1);
  assert.equal(totalSummary.ignoredCount, 1);
});

test('negative P&L margins compute accurate negative percentages', () => {
  const matches: LedgerMatchItem[] = [
    makeMatch({
      id: 'loss-1',
      accountName: 'BadFlipper',
      buyCostTotal: 10_000_000,
      sellNetTotal: 9_250_000,
      taxTotal: 185_000,
      netProfit: -750_000,
      status: 'matched',
    }),
  ];

  const { totalSummary, accountSummaries } = computeLedgerSummaries(matches);
  assert.equal(totalSummary.realizedProfit, -750_000);
  assert.equal(totalSummary.profitMarginPct, -7.5);
  assert.equal(totalSummary.winCount, 0);
  assert.equal(totalSummary.lossCount, 1);
  assert.equal(totalSummary.winRatePct, 0);
  assert.equal(accountSummaries[0].profitMarginPct, -7.5);
  assert.equal(calculateFlipMarginPct(-750_000, 10_000_000), -7.5);
});

test('zero or null buyCostTotal edge case yields 0% aggregate margin and null flip margin without NaN', () => {
  const matches: LedgerMatchItem[] = [
    makeMatch({
      id: 'zero-cost',
      accountName: 'LootSeller',
      buyCostTotal: 0,
      sellNetTotal: 500_000,
      taxTotal: 10_000,
      netProfit: 500_000,
      status: 'confirmed',
    }),
    makeMatch({
      id: 'null-cost',
      accountName: 'LootSeller',
      buyCostTotal: null,
      sellNetTotal: 200_000,
      taxTotal: 4_000,
      netProfit: 200_000,
      status: 'confirmed',
    }),
  ];

  const { totalSummary, accountSummaries } = computeLedgerSummaries(matches);
  assert.equal(totalSummary.totalBuyCost, 0);
  assert.equal(totalSummary.profitMarginPct, 0);
  assert.equal(Number.isNaN(totalSummary.profitMarginPct), false);
  assert.equal(accountSummaries[0].profitMarginPct, 0);

  assert.equal(calculateFlipMarginPct(500_000, 0), null);
  assert.equal(calculateFlipMarginPct(500_000, null), null);
  assert.equal(calculateFlipMarginPct(null, 1_000_000), null);
});

test('buildBookkeepingMatchesResponse preserves totalSummary & accountSummaries when filtering by account', () => {
  const allMatches: LedgerMatchItem[] = [
    makeMatch({
      id: 'm1',
      accountName: 'Alpha',
      buyCostTotal: 1_000_000,
      sellNetTotal: 1_100_000,
      taxTotal: 22_000,
      netProfit: 100_000,
      status: 'matched',
    }),
    makeMatch({
      id: 'm2',
      accountName: 'Beta',
      buyCostTotal: 2_000_000,
      sellNetTotal: 1_900_000,
      taxTotal: 38_000,
      netProfit: -100_000,
      status: 'matched',
    }),
    makeMatch({
      id: 'm3',
      accountName: 'Beta',
      buyCostTotal: null,
      sellNetTotal: 500_000,
      taxTotal: 10_000,
      netProfit: null,
      status: 'needs_review',
    }),
  ];

  const allOpenBuys: LedgerOpenBuyItem[] = [
    makeOpenBuy({ id: 'ob1', accountName: 'Alpha' }),
    makeOpenBuy({ id: 'ob2', accountName: 'Gamma' }),
  ];

  // Filtered to Beta
  const filtered = buildBookkeepingMatchesResponse({
    allMatches,
    allOpenBuys,
    requestedAccount: 'Beta',
  });

  assert.equal(filtered.configured, true);
  assert.equal(filtered.selectedAccount, 'Beta');
  assert.deepEqual(filtered.accounts, ['Alpha', 'Beta', 'Gamma']);
  assert.equal(filtered.accountSummaries.length, 3);

  // totalSummary still reflects ALL accounts (Alpha +100k, Beta -100k => 0 net)
  assert.equal(filtered.totalSummary.accountName, 'ALL');
  assert.equal(filtered.totalSummary.realizedProfit, 0);
  assert.equal(filtered.totalSummary.matchedFlipsCount, 2);

  // summary reflects only Beta
  assert.equal(filtered.summary.accountName, 'Beta');
  assert.equal(filtered.summary.realizedProfit, -100_000);
  assert.equal(filtered.summary.profitMarginPct, -5);
  assert.equal(filtered.summary.needsReviewCount, 1);

  // Lists are filtered to Beta
  assert.deepEqual(
    filtered.completedMatches.map((m) => m.id),
    ['m2']
  );
  assert.deepEqual(
    filtered.needsReview.map((m) => m.id),
    ['m3']
  );
  assert.equal(filtered.openBuys.length, 0);

  // Unfiltered ('all') returns everything and summary === totalSummary
  const unfiltered = buildBookkeepingMatchesResponse({
    allMatches,
    allOpenBuys,
    requestedAccount: 'all',
  });
  assert.equal(unfiltered.selectedAccount, 'all');
  assert.deepEqual(unfiltered.summary, unfiltered.totalSummary);
  assert.equal(unfiltered.completedMatches.length, 2);
  assert.equal(unfiltered.needsReview.length, 1);
  assert.equal(unfiltered.openBuys.length, 2);

  // Unknown account falls back cleanly to empty summary while preserving totals
  const unknown = buildBookkeepingMatchesResponse({
    allMatches,
    allOpenBuys,
    requestedAccount: 'UnknownRsn',
  });
  assert.equal(unknown.selectedAccount, 'UnknownRsn');
  assert.deepEqual(unknown.summary, createEmptyAccountSummary('UnknownRsn'));
  assert.equal(unknown.totalSummary.matchedFlipsCount, 2);
  assert.equal(unknown.completedMatches.length, 0);
});
