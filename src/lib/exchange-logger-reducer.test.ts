import test from 'node:test';
import assert from 'node:assert/strict';
import type { ExchangeLoggerSnapshot } from './exchange-logger-parser.ts';
import { reduceExchangeLoggerSnapshots } from './exchange-logger-reducer.ts';

const TZ = 0;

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
    max: null,
    offer: null,
    worth: 0,
    tax: 0,
    ...overrides,
  };
}

test('partial fill then full fill becomes 3 + 7, not 3 + 10', () => {
  const result = reduceExchangeLoggerSnapshots(
    [
      snap('10:00:00', 'BUYING', { qty: 3, worth: 459, max: 10, offer: 153 }),
      snap('10:00:05', 'BOUGHT', { qty: 10, worth: 1530, max: 10, offer: 153 }),
    ],
    { accountName: 'main', tzOffsetMinutes: TZ }
  );

  assert.deepEqual(
    result.deltas.map((d) => [d.quantity, d.grossTotal, d.netTotal]),
    [
      [3, 459, 459],
      [7, 1071, 1071],
    ]
  );
  assert.equal(result.slots['0'].qty, 10);
  assert.equal(result.slots['0'].startedAt, '2026-08-24T10:00:00.000Z');
  assert.deepEqual(
    result.deltas.map((d) => d.ledgerState),
    ['BOUGHT', 'BOUGHT']
  );
});

test('repeated identical snapshots emit nothing extra', () => {
  const line = snap('10:00:00', 'BUYING', {
    qty: 3,
    worth: 459,
    max: 10,
    offer: 153,
  });
  const result = reduceExchangeLoggerSnapshots([line, { ...line }], {
    accountName: 'main',
    tzOffsetMinutes: TZ,
  });
  assert.equal(result.deltas.length, 1);
  assert.equal(result.deltas[0].quantity, 3);
});

test('sell gross is net worth plus withheld tax', () => {
  const result = reduceExchangeLoggerSnapshots(
    [
      snap('10:00:00', 'SELLING', {
        qty: 2,
        worth: 298,
        tax: 6,
        max: 5,
        offer: 152,
      }),
      snap('10:00:05', 'SOLD', {
        qty: 5,
        worth: 745,
        tax: 15,
        max: 5,
        offer: 152,
      }),
    ],
    { accountName: 'main', tzOffsetMinutes: TZ }
  );

  assert.equal(result.deltas.length, 2);
  assert.deepEqual(
    result.deltas.map((d) => [d.quantity, d.grossTotal, d.taxTotal, d.netTotal]),
    [
      [2, 304, 6, 298],
      [3, 456, 9, 447],
    ]
  );
});

test('EMPTY resets the slot so a reused slot is not merged with the old offer', () => {
  const result = reduceExchangeLoggerSnapshots(
    [
      snap('10:00:00', 'BUYING', { qty: 0, max: 10, offer: 153 }),
      snap('10:00:05', 'BOUGHT', { qty: 10, worth: 1530, max: 10, offer: 153 }),
      snap('10:00:10', 'EMPTY', { itemId: 0, itemName: '' }),
      snap('10:10:00', 'BUYING', {
        itemId: 565,
        itemName: 'Blood rune',
        qty: 0,
        max: 5,
        offer: 200,
      }),
      snap('10:10:05', 'BOUGHT', {
        itemId: 565,
        itemName: 'Blood rune',
        qty: 5,
        worth: 1000,
        max: 5,
        offer: 200,
      }),
    ],
    { accountName: 'main', tzOffsetMinutes: TZ }
  );

  assert.deepEqual(
    result.deltas.map((d) => [d.itemId, d.quantity, d.grossTotal]),
    [
      [2351, 10, 1530],
      [565, 5, 1000],
    ]
  );
  assert.equal(result.slots['0'].itemId, 565);
});

test('a new offer in the same slot without an EMPTY line is detected by counters resetting', () => {
  const result = reduceExchangeLoggerSnapshots(
    [
      snap('10:00:00', 'BOUGHT', { qty: 10, worth: 1530, max: 10, offer: 153 }),
      snap('10:05:00', 'BUYING', { qty: 0, worth: 0, max: 5, offer: 170 }),
      snap('10:05:05', 'BOUGHT', { qty: 5, worth: 850, max: 5, offer: 170 }),
    ],
    { accountName: 'main', tzOffsetMinutes: TZ }
  );

  assert.deepEqual(
    result.deltas.map((d) => [d.quantity, d.grossTotal, d.offerPrice]),
    [
      [10, 1530, 153],
      [5, 850, 170],
    ]
  );
});

test('cancelled partial offer records only the filled portion', () => {
  const result = reduceExchangeLoggerSnapshots(
    [
      snap('10:00:00', 'BUYING', { qty: 0, max: 10, offer: 153 }),
      snap('10:00:05', 'BUYING', { qty: 4, worth: 612, max: 10, offer: 153 }),
      snap('10:00:09', 'CANCELLED_BUY', { qty: 4, worth: 612, max: 10 }),
    ],
    { accountName: 'main', tzOffsetMinutes: TZ }
  );

  assert.equal(result.deltas.length, 1);
  assert.equal(result.deltas[0].quantity, 4);
  assert.equal(result.deltas[0].grossTotal, 612);
});

test('SOLD lines without offer/max inherit them from the placement snapshot', () => {
  const result = reduceExchangeLoggerSnapshots(
    [
      snap('10:00:00', 'SELL', { qty: 0, max: 5, offer: 300 }),
      snap('10:00:05', 'SOLD', { qty: 2, worth: 588, tax: 12 }),
    ],
    { accountName: 'main', tzOffsetMinutes: TZ }
  );

  assert.equal(result.deltas.length, 1);
  assert.equal(result.deltas[0].offerPrice, 300);
  assert.equal(result.deltas[0].totalOfferQty, 5);
});

test('out-of-order snapshots are sorted chronologically before reducing', () => {
  const result = reduceExchangeLoggerSnapshots(
    [
      snap('10:00:05', 'BOUGHT', { qty: 10, worth: 1530, max: 10, offer: 153 }),
      snap('10:00:00', 'BUYING', { qty: 3, worth: 459, max: 10, offer: 153 }),
    ],
    { accountName: 'main', tzOffsetMinutes: TZ }
  );

  assert.deepEqual(
    result.deltas.map((d) => d.quantity),
    [3, 7]
  );
});

test('carries slot state between batches so incremental tailing stays correct', () => {
  const first = reduceExchangeLoggerSnapshots(
    [snap('10:00:00', 'BUYING', { qty: 3, worth: 459, max: 10, offer: 153 })],
    { accountName: 'main', tzOffsetMinutes: TZ }
  );
  assert.equal(first.deltas.length, 1);

  const second = reduceExchangeLoggerSnapshots(
    [snap('10:00:05', 'BOUGHT', { qty: 10, worth: 1530, max: 10, offer: 153 })],
    {
      accountName: 'main',
      tzOffsetMinutes: TZ,
      initialState: first.slots,
    }
  );

  assert.equal(second.deltas.length, 1);
  assert.equal(second.deltas[0].quantity, 7);
});

test('unknown states are skipped with a warning', () => {
  const result = reduceExchangeLoggerSnapshots(
    [snap('10:00:00', 'MYSTERY' as ExchangeLoggerSnapshot['state'], { qty: 1, worth: 1 })],
    { accountName: 'main', tzOffsetMinutes: TZ }
  );
  assert.equal(result.deltas.length, 0);
  assert.equal(result.warnings.length, 1);
});
