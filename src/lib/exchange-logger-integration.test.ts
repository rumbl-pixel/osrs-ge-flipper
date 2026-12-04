import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXCHANGE_LOGGER_SOURCE_VERSION,
  normalizeTradePayload,
} from './trade-ingest.ts';
import { reduceExchangeLoggerSnapshots } from './exchange-logger-reducer.ts';
import type { ExchangeLoggerSnapshot } from './exchange-logger-parser.ts';

function snap(
  time: string,
  state: ExchangeLoggerSnapshot['state'],
  overrides: Partial<ExchangeLoggerSnapshot> = {}
): ExchangeLoggerSnapshot {
  return {
    date: '2026-08-24',
    time,
    state,
    slot: 0,
    itemId: 2351,
    itemName: 'Iron bar',
    qty: 0,
    max: 10,
    offer: 153,
    worth: 0,
    tax: 0,
    ...overrides,
  };
}

test('reduced buy deltas normalise into exchange_logger ledger rows', () => {
  const reduced = reduceExchangeLoggerSnapshots(
    [
      snap('10:00:00', 'BUYING', { qty: 3, worth: 459 }),
      snap('10:00:05', 'BOUGHT', { qty: 10, worth: 1530 }),
    ],
    { accountName: 'r umbl', tzOffsetMinutes: 480 }
  );
  assert.equal(reduced.deltas.length, 2);

  const delta = reduced.deltas[1];
  const result = normalizeTradePayload({
    source: 'exchange_logger',
    accountName: delta.accountName,
    timestamp: delta.occurredAt,
    state: delta.ledgerState,
    slot: delta.slot,
    itemId: delta.itemId,
    itemName: delta.itemName,
    filledQty: delta.quantity,
    spent: delta.grossTotal,
    price: delta.offerPrice,
    tax: delta.taxTotal,
    totalQty: delta.totalOfferQty,
  });

  assert.equal(result.kind, 'row');
  if (result.kind !== 'row') return;

  assert.equal(result.row.source, 'exchange_logger');
  assert.equal(result.row.db_source, 'exchange_logger');
  assert.equal(result.row.source_version, EXCHANGE_LOGGER_SOURCE_VERSION);
  assert.equal(result.row.side, 'buy');
  assert.equal(result.row.quantity, 7);
  assert.equal(result.row.gross_total, 1071);
  assert.equal(result.row.tax, 0);
  assert.equal(result.row.net_total, 1071);
  assert.equal(result.row.unit_price, 153);
});

test('reduced sell deltas preserve gross, tax and net in the ledger row', () => {
  const reduced = reduceExchangeLoggerSnapshots(
    [
      snap('11:00:00', 'SELLING', {
        qty: 2,
        worth: 298,
        tax: 6,
        offer: 152,
      }),
      snap('11:00:05', 'SOLD', {
        qty: 5,
        worth: 745,
        tax: 15,
        offer: 152,
      }),
    ],
    { accountName: 'r umbl', tzOffsetMinutes: 480 }
  );

  const delta = reduced.deltas[1];
  const result = normalizeTradePayload({
    source: 'exchange_logger',
    accountName: delta.accountName,
    timestamp: delta.occurredAt,
    state: delta.ledgerState,
    slot: delta.slot,
    itemId: delta.itemId,
    itemName: delta.itemName,
    filledQty: delta.quantity,
    spent: delta.grossTotal,
    price: delta.offerPrice,
    tax: delta.taxTotal,
    totalQty: delta.totalOfferQty,
  });

  assert.equal(result.kind, 'row');
  if (result.kind !== 'row') return;

  assert.equal(result.row.side, 'sell');
  assert.equal(result.row.quantity, 3);
  assert.equal(result.row.gross_total, 456);
  assert.equal(result.row.tax, 9);
  assert.equal(result.row.net_total, 447);
});

test('the same reduced delta is idempotent across re-imports', () => {
  const reduced = reduceExchangeLoggerSnapshots(
    [snap('12:00:00', 'BOUGHT', { qty: 10, worth: 1530 })],
    { accountName: 'r umbl', tzOffsetMinutes: 480 }
  );
  const delta = reduced.deltas[0];
  const payload = {
    source: 'exchange_logger',
    accountName: delta.accountName,
    timestamp: delta.occurredAt,
    state: delta.ledgerState,
    slot: delta.slot,
    itemId: delta.itemId,
    itemName: delta.itemName,
    filledQty: delta.quantity,
    spent: delta.grossTotal,
    price: delta.offerPrice,
    tax: delta.taxTotal,
    totalQty: delta.totalOfferQty,
  };

  const first = normalizeTradePayload(payload);
  const second = normalizeTradePayload(payload);
  assert.equal(first.kind, 'row');
  assert.equal(second.kind, 'row');
  if (first.kind !== 'row' || second.kind !== 'row') return;
  assert.equal(first.row.idempotency_key, second.row.idempotency_key);
});
