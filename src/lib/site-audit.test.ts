import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTransactionsFromEvents, matchTransactionsFifo, type EngineTransaction } from './bookkeeping-engine.ts';
import { planMatchResolution } from './match-resolution.ts';
import { parseFlippingUtilitiesAccountJson, parseFlippingUtilitiesInstant } from './flipping-utilities-parser.ts';
import { buildMarketSnapshot } from './wiki-api.ts';

test('buildMarketSnapshot honors exempt item IDs (Old school bond 13190) and <50 GP items', () => {
  const snap = buildMarketSnapshot({
    mapping: [
      { id: 13190, name: 'Old school bond', members: false, limit: 100, icon: 'Old school bond.png' },
      { id: 4151, name: 'Abyssal whip', members: true, limit: 70, icon: 'Abyssal whip.png' },
      { id: 556, name: 'Air rune', members: false, limit: 25000, icon: 'Air rune.png' },
      { id: 20997, name: 'Twisted bow', members: true, limit: 8, icon: 'Twisted bow.png' },
    ],
    latestMap: {
      '13190': { high: 14_000_000, low: 13_800_000, highTime: 1, lowTime: 1 },
      '4151': { high: 1_600_000, low: 1_500_000, highTime: 1, lowTime: 1 },
      '556': { high: 5, low: 4, highTime: 1, lowTime: 1 },
      '20997': { high: 3_500_000_000, low: 3_400_000_000, highTime: 1, lowTime: 1 },
    },
    hourMap: {},
    dayMap: {
      '13190': { avgHighPrice: 14_000_000, avgLowPrice: 13_800_000, highPriceVolume: 100, lowPriceVolume: 100 },
      '4151': { avgHighPrice: 1_600_000, avgLowPrice: 1_500_000, highPriceVolume: 100, lowPriceVolume: 100 },
      '556': { avgHighPrice: 5, avgLowPrice: 4, highPriceVolume: 100, lowPriceVolume: 100 },
      '20997': { avgHighPrice: 3_500_000_000, avgLowPrice: 3_400_000_000, highPriceVolume: 1, lowPriceVolume: 1 },
    },
  });
  const byId = new Map(snap.items.map((i) => [i.id, i]));
  assert.equal(byId.get(13190)?.tax, 0);
  assert.equal(byId.get(13190)?.netMargin, 200_000);
  assert.equal(byId.get(4151)?.tax, 32_000);
  assert.equal(byId.get(4151)?.netMargin, 68_000);
  assert.equal(byId.get(556)?.tax, 0);
  assert.equal(byId.get(20997)?.tax, 5_000_000);
  assert.equal(byId.get(20997)?.netMargin, 95_000_000);
});

test('FIFO partial splits stay exact when total*qty exceeds 2^53 (BigInt scaling)', () => {
  const base = { source: 'mobile' as const, accountName: 'main', offerState: null, slot: null, itemId: 20997, itemName: 'Twisted bow', totalOfferQty: null };
  const txs: EngineTransaction[] = [
    { ...base, id: 'b1', externalEventId: 'b1', side: 'buy', quantity: 3, unitPrice: 3_000_000_001, grossTotal: 9_000_000_003, taxTotal: 0, netTotal: 9_000_000_003, remainingQty: 3, occurredAt: '2026-01-01T00:00:00Z' },
    { ...base, id: 's1', externalEventId: 's1', side: 'sell', quantity: 1, unitPrice: 3_100_000_000, grossTotal: 3_100_000_000, taxTotal: 5_000_000, netTotal: 3_095_000_000, remainingQty: 1, occurredAt: '2026-01-01T01:00:00Z' },
  ];
  const res = matchTransactionsFifo(txs);
  assert.equal(res.matches[0].buyCostTotal, 3_000_000_001);
  assert.equal(res.matches[0].netProfit, 94_999_999);
});

test('buildTransactionsFromEvents ignores overflowing totals and clamps reported tax > gross', () => {
  const ev = { source: 'mobile' as const, accountName: 'main', offerState: null, slot: null, itemId: 4151, itemName: 'Abyssal whip', totalOfferQty: null, occurredAt: '2026-01-01T00:00:00Z' };
  const built = buildTransactionsFromEvents([
    { ...ev, externalEventId: 'overflow', side: 'buy', quantity: 10_000_000, unitPrice: 2_000_000_000 },
    { ...ev, externalEventId: 'badtax', side: 'sell', quantity: 1, unitPrice: 1_000, reportedTaxTotal: 5_000 },
  ]);
  assert.equal(built.ignoredCount, 1);
  assert.equal(built.transactions.length, 1);
  assert.equal(built.transactions[0].taxTotal, 20);
  assert.ok(built.transactions[0].netTotal >= 0);
});

test('planMatchResolution rejects corrupt buy lots (remainingQty > quantity)', () => {
  assert.throws(
    () =>
      planMatchResolution(
        { id: 'm', accountName: 'main', itemId: 1, itemName: 'x', sellTransactionId: 's', quantity: 5, sellGrossTotal: 500, taxTotal: 10, sellNetTotal: 490, status: 'needs_review', closedAt: '2026-01-01T00:00:00Z' },
        { action: 'link_buy', buyTransactionId: 'b' },
        { id: 'b', accountName: 'main', itemId: 1, itemName: 'x', quantity: 2, remainingQty: 5, netTotal: 200, occurredAt: '2026-01-01T00:00:00Z' }
      ),
    /remaining/i
  );
});

test('Flipping Utilities parser rejects negative epochs and overflowing qty*price', () => {
  assert.equal(parseFlippingUtilitiesInstant(-5), null);
  const parsed = parseFlippingUtilitiesAccountJson(
    {
      trades: [
        {
          id: 4151,
          name: 'Abyssal whip',
          h: { sO: [{ uuid: 'o1', b: true, id: 4151, cQIT: 10_000_000, tQIT: 10_000_000, p: 2_000_000_000, t: '2026-01-01T00:00:00Z', s: 0, st: 'BOUGHT' }] },
        },
      ],
    },
    { accountName: 'main' }
  );
  assert.equal(parsed.offers.length, 0);
  assert.equal(parsed.skippedMalformed, 1);
});
