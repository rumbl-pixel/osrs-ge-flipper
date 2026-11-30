import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateGeTax,
  DEFAULT_GE_TAX_RULES,
  type GeTaxRulesConfig,
} from '../config/ge-tax-rules.ts';
import {
  buildTransactionsFromEvents,
  matchTransactionsFifo,
  type NormalizedImportEvent,
} from './bookkeeping-engine.ts';

test('calculateGeTax applies historical eras, 2% / 5M cap, <50 GP exemption, and exempt item IDs', () => {
  // Pre-GE tax era (before 2021-12-09)
  const preTax = calculateGeTax({
    side: 'sell',
    unitPrice: 10_000_000,
    quantity: 1,
    itemId: 4151,
    occurredAt: '2021-12-01T00:00:00Z',
  });
  assert.equal(preTax.taxPerItem, 0);
  assert.equal(preTax.taxTotal, 0);
  assert.equal(preTax.eraId, 'pre_tax');

  // 1% era (2021-12-09 to 2025-05-29): 1% tax, Lobster (379) NOT yet exempt, Bond (13190) exempt
  const oldEraAbyssal = calculateGeTax({
    side: 'sell',
    unitPrice: 1_500_000,
    quantity: 2,
    itemId: 4151,
    occurredAt: '2024-06-01T00:00:00Z',
  });
  assert.equal(oldEraAbyssal.taxPerItem, 15_000);
  assert.equal(oldEraAbyssal.taxTotal, 30_000);
  assert.equal(oldEraAbyssal.netTotal, 2_970_000);
  assert.equal(oldEraAbyssal.eraId, 'era_1pct_2021');

  const oldEraLobster = calculateGeTax({
    side: 'sell',
    unitPrice: 200,
    quantity: 100,
    itemId: 379,
    occurredAt: '2024-06-01T00:00:00Z',
  });
  assert.equal(oldEraLobster.taxPerItem, 2);
  assert.equal(oldEraLobster.taxTotal, 200);

  // Current 2% era (2025-05-29+): 2% tax, <50 GP exempt, 5M cap at 250M+, >2.147B safe, Lobster & House tab exempt
  const under50 = calculateGeTax({
    side: 'sell',
    unitPrice: 49,
    quantity: 1000,
    itemId: 556,
    occurredAt: '2026-11-27T12:00:00Z',
  });
  assert.equal(under50.taxTotal, 0);
  assert.equal(under50.isExempt, true);

  const at50 = calculateGeTax({
    side: 'sell',
    unitPrice: 50,
    quantity: 100,
    itemId: 556,
    occurredAt: '2026-11-27T12:00:00Z',
  });
  assert.equal(at50.taxPerItem, 1);
  assert.equal(at50.taxTotal, 100);

  const megaItem = calculateGeTax({
    side: 'sell',
    unitPrice: 3_500_000_000,
    quantity: 1,
    itemId: 20997,
    occurredAt: '2026-11-27T12:00:00Z',
  });
  assert.equal(megaItem.taxPerItem, 5_000_000);
  assert.equal(megaItem.taxTotal, 5_000_000);
  assert.equal(megaItem.netTotal, 3_495_000_000);

  const newEraExempt = calculateGeTax({
    side: 'sell',
    unitPrice: 600,
    quantity: 500,
    itemId: 8013, // Teleport to house (tablet)
    occurredAt: '2026-11-27T12:00:00Z',
  });
  assert.equal(newEraExempt.taxTotal, 0);
  assert.equal(newEraExempt.isExempt, true);

  // Buy side never pays tax
  const buySide = calculateGeTax({
    side: 'buy',
    unitPrice: 1_500_000,
    quantity: 1,
    itemId: 4151,
    occurredAt: '2026-11-27T12:00:00Z',
  });
  assert.equal(buySide.taxTotal, 0);

  // Custom decoupled config override works
  const customRules: GeTaxRulesConfig = {
    eras: [
      {
        id: 'custom_5pct',
        effectiveFrom: '2020-01-01T00:00:00Z',
        rate: 0.05,
        capPerItem: 1_000_000,
        exemptBelowPrice: 20,
        exemptItemIds: new Set<number>([4151]),
      },
    ],
  };
  const customNormal = calculateGeTax({
    side: 'sell',
    unitPrice: 1_000,
    quantity: 10,
    itemId: 565,
    occurredAt: '2026-11-27T12:00:00Z',
    rules: customRules,
  });
  assert.equal(customNormal.taxTotal, 500);
  assert.ok(DEFAULT_GE_TAX_RULES.eras.length >= 3);
});

test('Case 1: complete buy and sell pairs cleanly with 2% GE tax and exact profit', () => {
  const events: NormalizedImportEvent[] = [
    {
      externalEventId: 'fu:1',
      source: 'flipping_utilities',
      accountName: 'main',
      side: 'buy',
      offerState: 'BOUGHT',
      slot: 0,
      itemId: 4151,
      itemName: 'Abyssal whip',
      quantity: 1,
      totalOfferQty: 1,
      unitPrice: 1_500_000,
      occurredAt: '2026-11-27T10:00:00Z',
    },
    {
      externalEventId: 'fu:2',
      source: 'flipping_utilities',
      accountName: 'main',
      side: 'sell',
      offerState: 'SOLD',
      slot: 0,
      itemId: 4151,
      itemName: 'Abyssal whip',
      quantity: 1,
      totalOfferQty: 1,
      unitPrice: 1_600_000,
      occurredAt: '2026-11-27T10:15:00Z',
    },
  ];

  const ingested = buildTransactionsFromEvents(events);
  assert.equal(ingested.transactions.length, 2);

  const result = matchTransactionsFifo(ingested.transactions);
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].status, 'matched');
  assert.equal(result.matches[0].quantity, 1);
  assert.equal(result.matches[0].buyCostTotal, 1_500_000);
  assert.equal(result.matches[0].sellGrossTotal, 1_600_000);
  assert.equal(result.matches[0].taxTotal, 32_000);
  assert.equal(result.matches[0].sellNetTotal, 1_568_000);
  assert.equal(result.matches[0].netProfit, 68_000);
  assert.equal(result.summary.realizedProfit, 68_000);
  assert.equal(result.summary.openBuyLotsCount, 0);
});

test('Case 2: partial fills match FIFO across multiple buys and multiple sells without rounding drift', () => {
  const events: NormalizedImportEvent[] = [
    // Buy 30 @ 1,000 then Buy 50 @ 1,100
    {
      externalEventId: 'ev:b1',
      source: 'flipping_utilities',
      accountName: 'main',
      side: 'buy',
      offerState: 'BOUGHT',
      slot: 1,
      itemId: 565,
      itemName: 'Blood rune',
      quantity: 30,
      totalOfferQty: 30,
      unitPrice: 1_000,
      occurredAt: '2026-11-27T09:00:00Z',
    },
    {
      externalEventId: 'ev:b2',
      source: 'flipping_utilities',
      accountName: 'main',
      side: 'buy',
      offerState: 'BOUGHT',
      slot: 2,
      itemId: 565,
      itemName: 'Blood rune',
      quantity: 50,
      totalOfferQty: 50,
      unitPrice: 1_100,
      occurredAt: '2026-11-27T09:05:00Z',
    },
    // Sell 60 @ 1,300 (tax = 26/item = 1,560 total -> net = 76,440)
    {
      externalEventId: 'ev:s1',
      source: 'flipping_utilities',
      accountName: 'main',
      side: 'sell',
      offerState: 'SOLD',
      slot: 1,
      itemId: 565,
      itemName: 'Blood rune',
      quantity: 60,
      totalOfferQty: 60,
      unitPrice: 1_300,
      occurredAt: '2026-11-27T09:20:00Z',
    },
  ];

  const ingested = buildTransactionsFromEvents(events);
  const result = matchTransactionsFifo(ingested.transactions);

  assert.equal(result.matches.length, 2);
  // First 30 matched against b1 @ 1,000
  assert.equal(result.matches[0].quantity, 30);
  assert.equal(result.matches[0].buyCostTotal, 30_000);
  assert.equal(result.matches[0].taxTotal, 780);
  assert.equal(result.matches[0].netProfit, 38_220 - 30_000);

  // Next 30 matched against b2 @ 1,100
  assert.equal(result.matches[1].quantity, 30);
  assert.equal(result.matches[1].buyCostTotal, 33_000);
  assert.equal(result.matches[1].taxTotal, 780);
  assert.equal(result.matches[1].netProfit, 38_220 - 33_000);

  // 20 remaining on buy b2
  assert.equal(result.summary.openBuyLotsCount, 1);
  const openBuy = result.transactions.find((t) => t.id === ingested.transactions[1].id);
  assert.equal(openBuy?.remainingQty, 20);
});

test('Case 3: cancelled offers ignore zero-qty/in-progress states and keep filled partial cancels', () => {
  const events: NormalizedImportEvent[] = [
    // In-progress BUYING tick -> ignored
    {
      externalEventId: 'ev:buying',
      source: 'flipping_utilities',
      accountName: 'main',
      side: 'buy',
      offerState: 'BUYING',
      slot: 0,
      itemId: 4151,
      itemName: 'Abyssal whip',
      quantity: 0,
      totalOfferQty: 10,
      unitPrice: 1_500_000,
      occurredAt: '2026-11-27T11:00:00Z',
    },
    // Cancelled buy with 0 filled -> ignored
    {
      externalEventId: 'ev:cancel0',
      source: 'flipping_utilities',
      accountName: 'main',
      side: 'buy',
      offerState: 'CANCELLED_BUY',
      slot: 0,
      itemId: 4151,
      itemName: 'Abyssal whip',
      quantity: 0,
      totalOfferQty: 10,
      unitPrice: 1_500_000,
      occurredAt: '2026-11-27T11:01:00Z',
    },
    // Cancelled buy with 2 filled out of 10 -> accepted
    {
      externalEventId: 'ev:cancel2',
      source: 'flipping_utilities',
      accountName: 'main',
      side: 'buy',
      offerState: 'CANCELLED_BUY',
      slot: 0,
      itemId: 4151,
      itemName: 'Abyssal whip',
      quantity: 2,
      totalOfferQty: 10,
      unitPrice: 1_500_000,
      occurredAt: '2026-11-27T11:02:00Z',
    },
    {
      externalEventId: 'ev:sell2',
      source: 'flipping_utilities',
      accountName: 'main',
      side: 'sell',
      offerState: 'SOLD',
      slot: 1,
      itemId: 4151,
      itemName: 'Abyssal whip',
      quantity: 2,
      totalOfferQty: 2,
      unitPrice: 1_600_000,
      occurredAt: '2026-11-27T11:10:00Z',
    },
  ];

  const ingested = buildTransactionsFromEvents(events);
  assert.equal(ingested.ignoredCount, 2);
  assert.equal(ingested.transactions.length, 2);

  const result = matchTransactionsFifo(ingested.transactions);
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].quantity, 2);
  assert.equal(result.matches[0].netProfit, 136_000);
});

test('Case 4: sell with no matching buy (or excess sell qty) routes remainder to needs_review', () => {
  const events: NormalizedImportEvent[] = [
    {
      externalEventId: 'ev:b10',
      source: 'flipping_utilities',
      accountName: 'main',
      side: 'buy',
      offerState: 'BOUGHT',
      slot: 0,
      itemId: 2,
      itemName: 'Cannonball',
      quantity: 10,
      totalOfferQty: 10,
      unitPrice: 150,
      occurredAt: '2026-11-27T12:00:00Z',
    },
    {
      externalEventId: 'ev:s25',
      source: 'flipping_utilities',
      accountName: 'main',
      side: 'sell',
      offerState: 'SOLD',
      slot: 0,
      itemId: 2,
      itemName: 'Cannonball',
      quantity: 25,
      totalOfferQty: 25,
      unitPrice: 200,
      occurredAt: '2026-11-27T12:15:00Z',
    },
  ];

  const ingested = buildTransactionsFromEvents(events);
  const result = matchTransactionsFifo(ingested.transactions);

  assert.equal(result.matches.length, 2);
  assert.equal(result.matches[0].status, 'matched');
  assert.equal(result.matches[0].quantity, 10);

  assert.equal(result.matches[1].status, 'needs_review');
  assert.equal(result.matches[1].reviewReason, 'unmatched_sell');
  assert.equal(result.matches[1].quantity, 15);
  assert.equal(result.matches[1].buyTransactionId, null);
  assert.equal(result.matches[1].buyCostTotal, null);
  assert.equal(result.matches[1].netProfit, null);
  assert.equal(result.summary.needsReviewCount, 1);
});

test('Case 5 & 6: duplicate imports are skipped and accounts stay isolated', () => {
  const events: NormalizedImportEvent[] = [
    {
      externalEventId: 'dup:1',
      source: 'flipping_utilities',
      accountName: 'main',
      side: 'buy',
      offerState: 'BOUGHT',
      slot: 0,
      itemId: 4151,
      itemName: 'Abyssal whip',
      quantity: 1,
      totalOfferQty: 1,
      unitPrice: 1_500_000,
      occurredAt: '2026-11-27T13:00:00Z',
    },
    // Same externalEventId in batch -> duplicate
    {
      externalEventId: 'dup:1',
      source: 'flipping_utilities',
      accountName: 'main',
      side: 'buy',
      offerState: 'BOUGHT',
      slot: 0,
      itemId: 4151,
      itemName: 'Abyssal whip',
      quantity: 1,
      totalOfferQty: 1,
      unitPrice: 1_500_000,
      occurredAt: '2026-11-27T13:00:00Z',
    },
    // Already in DB -> duplicate
    {
      externalEventId: 'already-in-db',
      source: 'flipping_utilities',
      accountName: 'main',
      side: 'buy',
      offerState: 'BOUGHT',
      slot: 1,
      itemId: 4151,
      itemName: 'Abyssal whip',
      quantity: 1,
      totalOfferQty: 1,
      unitPrice: 1_500_000,
      occurredAt: '2026-11-27T13:01:00Z',
    },
    // Sell on alt account must NOT match main account buy
    {
      externalEventId: 'alt:sell1',
      source: 'flipping_utilities',
      accountName: 'alt_iron',
      side: 'sell',
      offerState: 'SOLD',
      slot: 0,
      itemId: 4151,
      itemName: 'Abyssal whip',
      quantity: 1,
      totalOfferQty: 1,
      unitPrice: 1_600_000,
      occurredAt: '2026-11-27T13:05:00Z',
    },
  ];

  const ingested = buildTransactionsFromEvents(events, {
    existingExternalIds: new Set(['already-in-db']),
  });
  assert.equal(ingested.duplicateCount, 2);
  assert.equal(ingested.transactions.length, 2);

  const result = matchTransactionsFifo(ingested.transactions);
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].status, 'needs_review');
  assert.equal(result.matches[0].accountName, 'alt_iron');
});
