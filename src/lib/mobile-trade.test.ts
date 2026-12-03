import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTransactionsFromEvents,
  matchTransactionsFifo,
  type NormalizedImportEvent,
} from './bookkeeping-engine.ts';
import {
  MOBILE_QUICK_LOG_VERSION,
  parseMobileQuickLogInput,
} from './mobile-trade.ts';

test('parseMobileQuickLogInput normalizes valid buy and sell with source="mobile"', () => {
  const buy = parseMobileQuickLogInput({
    clientRequestId: '11111111-2222-4333-8444-555555555555',
    accountName: 'Main',
    side: 'buy',
    itemId: 4151,
    itemName: 'Abyssal whip',
    quantity: 2,
    unitPrice: 1_500_000,
    occurredAt: '2026-11-27T10:00:00Z',
  });

  assert.equal(buy.rawEvent.source, 'mobile');
  assert.equal(buy.rawEvent.source_version, MOBILE_QUICK_LOG_VERSION);
  assert.equal(buy.rawEvent.external_event_id, 'mobile:11111111-2222-4333-8444-555555555555');
  assert.equal(buy.normalized.offerState, null);
  assert.equal(buy.normalized.slot, null);

  const sell = parseMobileQuickLogInput({
    clientRequestId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    accountName: 'Main',
    side: 'sell',
    itemId: 4151,
    itemName: 'Abyssal whip',
    quantity: 2,
    unitPrice: 1_600_000,
    occurredAt: '2026-11-27T11:00:00Z',
  });

  const built = buildTransactionsFromEvents([buy.normalized, sell.normalized]);
  assert.equal(built.transactions.length, 2);
  assert.equal(built.transactions[1].taxTotal, 64_000);
  assert.equal(built.transactions[1].netTotal, 3_136_000);

  const matched = matchTransactionsFifo(built.transactions);
  assert.equal(matched.summary.matchedCount, 1);
  assert.equal(matched.summary.realizedProfit, 136_000);
});

test('mobile quick-log respects exempt items, <50 GP, 5M cap (>2.147B), and taxExemptOverride', () => {
  // Exempt item: Old school bond (13190) -> 0 tax
  const bondSell = parseMobileQuickLogInput({
    clientRequestId: 'bond-1111-2222-3333',
    side: 'sell',
    itemId: 13190,
    itemName: 'Old school bond',
    quantity: 1,
    unitPrice: 14_000_000,
    occurredAt: '2026-11-27T12:00:00Z',
  });

  // Under 50 GP -> 0 tax
  const airSell = parseMobileQuickLogInput({
    clientRequestId: 'air-1111-2222-3333',
    side: 'sell',
    itemId: 556,
    itemName: 'Air rune',
    quantity: 10_000,
    unitPrice: 5,
    occurredAt: '2026-11-27T12:05:00Z',
  });

  // >2.147B Platinum-token sell -> 5M tax cap
  const tbowSell = parseMobileQuickLogInput({
    clientRequestId: 'tbow-1111-2222-3333',
    side: 'sell',
    itemId: 20997,
    itemName: 'Twisted bow',
    quantity: 1,
    unitPrice: 3_500_000_000,
    occurredAt: '2026-11-27T12:10:00Z',
  });

  // Explicit taxExemptOverride -> reportedTaxTotal = 0
  const overrideSell = parseMobileQuickLogInput({
    clientRequestId: 'ovr-1111-2222-3333',
    side: 'sell',
    itemId: 4151,
    itemName: 'Abyssal whip',
    quantity: 1,
    unitPrice: 1_500_000,
    taxExemptOverride: true,
    occurredAt: '2026-11-27T12:15:00Z',
  });

  const built = buildTransactionsFromEvents([
    bondSell.normalized,
    airSell.normalized,
    tbowSell.normalized,
    overrideSell.normalized,
  ]);

  assert.equal(built.transactions[0].taxTotal, 0);
  assert.equal(built.transactions[1].taxTotal, 0);
  assert.equal(built.transactions[2].taxTotal, 5_000_000);
  assert.equal(built.transactions[2].netTotal, 3_495_000_000);
  assert.equal(built.transactions[3].taxTotal, 0);
});

test('mobile quick-log pairs cross-source with Flipping Utilities desktop buys and handles duplicates', () => {
  const desktopBuy: NormalizedImportEvent = {
    externalEventId: 'fu:Main:uuid-1',
    source: 'flipping_utilities',
    accountName: 'Main',
    side: 'buy',
    offerState: 'BOUGHT',
    slot: 0,
    itemId: 565,
    itemName: 'Blood rune',
    quantity: 1_000,
    totalOfferQty: 1_000,
    unitPrice: 200,
    occurredAt: '2026-11-27T08:00:00Z',
  };

  const mobileSell = parseMobileQuickLogInput({
    clientRequestId: 'mob-sell-12345678',
    accountName: 'Main',
    side: 'sell',
    itemId: 565,
    itemName: 'Blood rune',
    quantity: 1_500,
    unitPrice: 250,
    occurredAt: '2026-11-27T09:00:00Z',
  });

  const built = buildTransactionsFromEvents([
    desktopBuy,
    mobileSell.normalized,
    mobileSell.normalized, // duplicate clientRequestId -> skipped
  ]);
  assert.equal(built.duplicateCount, 1);
  assert.equal(built.transactions.length, 2);

  const matched = matchTransactionsFifo(built.transactions);
  // 1,000 matched against desktop buy + 500 unmatched routed to needs_review
  assert.equal(matched.summary.matchedCount, 1);
  assert.equal(matched.summary.needsReviewCount, 1);
  assert.equal(matched.summary.realizedProfit, 45_000); // 1000 * (245 - 200)
});

test('parseMobileQuickLogInput rejects invalid inputs', () => {
  assert.throws(
    () =>
      parseMobileQuickLogInput({
        clientRequestId: 'short',
        side: 'buy',
        itemId: 4151,
        itemName: 'Whip',
        quantity: 1,
        unitPrice: 100,
      }),
    /clientRequestId/i
  );

  assert.throws(
    () =>
      parseMobileQuickLogInput({
        clientRequestId: 'valid-uuid-1234',
        side: 'swap',
        itemId: 4151,
        itemName: 'Whip',
        quantity: 1,
        unitPrice: 100,
      }),
    /side/i
  );

  assert.throws(
    () =>
      parseMobileQuickLogInput({
        clientRequestId: 'valid-uuid-1234',
        side: 'buy',
        itemId: 4151,
        itemName: 'Whip',
        quantity: 0,
        unitPrice: 100,
      }),
    /quantity/i
  );

  assert.throws(
    () =>
      parseMobileQuickLogInput({
        clientRequestId: 'valid-uuid-1234',
        side: 'buy',
        itemId: 4151,
        itemName: 'Whip',
        quantity: 1,
        unitPrice: -10,
      }),
    /unitPrice/i
  );

  assert.throws(
    () =>
      parseMobileQuickLogInput({
        clientRequestId: 'valid-uuid-1234',
        side: 'buy',
        itemId: 2_147_483_648,
        itemName: 'Whip',
        quantity: 1,
        unitPrice: 100,
      }),
    /32-bit/i
  );

  assert.throws(
    () =>
      parseMobileQuickLogInput({
        clientRequestId: 'valid-uuid-1234',
        accountName: 'a'.repeat(65),
        side: 'buy',
        itemId: 4151,
        itemName: 'Whip',
        quantity: 1,
        unitPrice: 100,
      }),
    /accountName/i
  );

  const sanitized = parseMobileQuickLogInput({
    clientRequestId: 'valid-uuid-5678',
    side: 'buy',
    itemId: 4151,
    itemName: 'Abyssal whip',
    quantity: 1,
    unitPrice: 1_500_000,
    untrustedBlob: 'x'.repeat(5000),
  });
  assert.equal('untrustedBlob' in sanitized.rawEvent.raw_payload, false);
});
