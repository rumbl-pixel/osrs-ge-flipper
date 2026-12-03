import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTradePayload, verifyBearerToken } from './trade-ingest.ts';
import { matchTransactionsFifo, type EngineTransaction } from './bookkeeping-engine.ts';
import { fetchAllPages, fetchAllPagesWithMeta, recomputeFifoForBuckets } from './supabase-fifo.ts';

const TS_2026_BASE = Date.parse('2026-11-28T06:40:00.123Z');

test('verifyBearerToken enforces constant-time exact bearer match', () => {
  assert.equal(verifyBearerToken('Bearer my-secret-token', 'my-secret-token'), true);
  assert.equal(verifyBearerToken('Bearer wrong-token', 'my-secret-token'), false);
  assert.equal(verifyBearerToken('Basic my-secret-token', 'my-secret-token'), false);
  assert.equal(verifyBearerToken(null, 'my-secret-token'), false);
  assert.equal(verifyBearerToken('Bearer ', ''), false);
  assert.equal(verifyBearerToken('Bearer abc', undefined), false);
});

test('normalizeTradePayload ignores non-terminal states and zero-qty cancellations', () => {
  const buying = normalizeTradePayload({
    date: '2026-11-27',
    time: '20:00:00',
    state: 'BUYING',
    slot: 0,
    item: 4151,
    qty: 0,
    max: 1,
    worth: 0,
    offer: 1_500_000,
    itemName: 'Abyssal whip',
    tax: 0,
  });
  assert.equal(buying.kind, 'ignored');

  const zeroCancel = normalizeTradePayload({
    date: '2026-11-27',
    time: '20:01:00',
    state: 'CANCELLED_BUY',
    slot: 0,
    item: 4151,
    qty: 0,
    max: 10,
    worth: 0,
    offer: 1_500_000,
    itemName: 'Abyssal whip',
    tax: 0,
  });
  assert.equal(zeroCancel.kind, 'ignored');

  // GE Terminal plugin format non-terminal & zero-qty cancel
  const gtSelling = normalizeTradePayload({
    source: 'geterminal',
    rsn: 'r umbl',
    slot: 2,
    itemId: 4151,
    itemName: 'Abyssal whip',
    state: 'SELLING',
    side: 'sell',
    price: 1_550_000,
    totalQty: 5,
    filledQty: 2,
    spent: 3_100_000,
    tax: 0,
    timestamp: TS_2026_BASE,
  });
  assert.equal(gtSelling.kind, 'ignored');

  const gtZeroCancel = normalizeTradePayload({
    source: 'geterminal',
    rsn: 'r umbl',
    slot: 2,
    itemId: 4151,
    itemName: 'Abyssal whip',
    state: 'CANCELLED_SELL',
    side: 'sell',
    price: 1_550_000,
    totalQty: 5,
    filledQty: 0,
    spent: 0,
    tax: 0,
    timestamp: TS_2026_BASE,
  });
  assert.equal(gtZeroCancel.kind, 'ignored');
});

test('normalizeTradePayload handles legacy Exchange Logger terminal buys, partial cancels, and >2.147B sells', () => {
  const partialCancel = normalizeTradePayload({
    date: '2026-11-27',
    time: '20:05:10',
    state: 'CANCELLED_BUY',
    slot: 2,
    item: 565,
    qty: 2000,
    max: 5000,
    worth: 400_000,
    offer: 205,
    itemName: 'Blood rune',
    tax: 0,
  });
  assert.equal(partialCancel.kind, 'row');
  if (partialCancel.kind === 'row') {
    assert.equal(partialCancel.row.db_source, 'exchange_logger');
    assert.equal(partialCancel.row.side, 'buy');
    assert.equal(partialCancel.row.quantity, 2000);
    assert.equal(partialCancel.row.max_quantity, 5000);
    assert.equal(partialCancel.row.unit_price, 200);
    assert.equal(partialCancel.row.gross_total, 400_000);
    assert.equal(partialCancel.row.tax, 0);
    assert.equal(partialCancel.row.net_total, 400_000);
  }

  // Platinum-token scale sell (>2.147B) with 5M tax cap
  const megaSell = normalizeTradePayload({
    date: '2026-11-27',
    time: '20:10:00',
    state: 'SOLD',
    slot: 1,
    item: 20997,
    qty: 1,
    max: 1,
    worth: 3_495_000_000,
    offer: 3_500_000_000,
    itemName: 'Twisted bow',
    tax: 5_000_000,
  });
  assert.equal(megaSell.kind, 'row');
  if (megaSell.kind === 'row') {
    assert.equal(megaSell.row.side, 'sell');
    assert.equal(megaSell.row.gross_total, 3_500_000_000);
    assert.equal(megaSell.row.tax, 5_000_000);
    assert.equal(megaSell.row.net_total, 3_495_000_000);
    assert.equal(megaSell.row.unit_price, 3_500_000_000);
    assert.ok(megaSell.row.idempotency_key.startsWith('el:'));
  }

  // Identical payload produces identical idempotency_key
  const megaSellDup = normalizeTradePayload({
    date: '2026-11-27',
    time: '20:10:00',
    state: 'SOLD',
    slot: 1,
    item: 20997,
    qty: 1,
    max: 1,
    worth: 3_495_000_000,
    offer: 3_500_000_000,
    itemName: 'Twisted bow',
    tax: 5_000_000,
  });
  assert.equal(megaSellDup.kind, 'row');
  if (megaSell.kind === 'row' && megaSellDup.kind === 'row') {
    assert.equal(megaSell.row.idempotency_key, megaSellDup.row.idempotency_key);
  }
});

test('normalizeTradePayload handles real GE Terminal dual-schema and native payloads, 64-bit GP, tax rules, and partial cancels', () => {
  // Exact dual-schema payload emitted by SelfHostedSyncClient.java
  const dualSell = normalizeTradePayload({
    source: 'geterminal',
    rsn: 'r umbl',
    accountName: 'r umbl',
    slot: 1,
    itemId: 4151,
    itemName: 'Abyssal whip',
    state: 'CANCELLED_SELL',
    side: 'sell',
    price: 1_500_000,
    totalQty: 10,
    filledQty: 4,
    spent: 6_000_000,
    tax: 120_000,
    timestamp: TS_2026_BASE,
    occurredAt: '2026-11-28T06:40:00.123Z',
    date: '2026-11-28',
    time: '06:40:00',
    tzOffset: 'Z',
    item: 4151,
    qty: 4,
    max: 10,
    offer: 1_500_000,
    worth: 5_880_000,
  });
  assert.equal(dualSell.kind, 'row');
  if (dualSell.kind === 'row') {
    assert.equal(dualSell.row.source, 'geterminal');
    assert.equal(dualSell.row.db_source, 'exchange_logger');
    assert.equal(dualSell.row.account_name, 'r umbl');
    assert.equal(dualSell.row.side, 'sell');
    assert.equal(dualSell.row.raw_state, 'CANCELLED_SELL');
    assert.equal(dualSell.row.quantity, 4);
    assert.equal(dualSell.row.max_quantity, 10);
    assert.equal(dualSell.row.gross_total, 6_000_000);
    assert.equal(dualSell.row.tax, 120_000);
    assert.equal(dualSell.row.net_total, 5_880_000);
    assert.equal(dualSell.row.occurred_at, '2026-11-28T06:40:00.123Z');
    assert.ok(dualSell.row.idempotency_key.startsWith('gt:'));
  }

  // Native GE Terminal payload (without legacy Exchange Logger aliases) + >2.147B 5M cap enforcement
  const megaNative = normalizeTradePayload({
    rsn: 'lil rumb',
    slot: 5,
    itemId: 20997,
    itemName: 'Twisted bow',
    state: 'SOLD',
    side: 'sell',
    price: 3_500_000_000,
    totalQty: 3,
    filledQty: 3,
    spent: 10_500_000_000,
    tax: 210_000_000, // Uncapped 2% -> must be clamped to 5M * 3 = 15M
    timestamp: TS_2026_BASE + 500,
  });
  assert.equal(megaNative.kind, 'row');
  if (megaNative.kind === 'row') {
    assert.equal(megaNative.row.account_name, 'lil rumb');
    assert.equal(megaNative.row.gross_total, 10_500_000_000);
    assert.equal(megaNative.row.tax, 15_000_000);
    assert.equal(megaNative.row.net_total, 10_485_000_000);
  }

  // Exempt item (Old school bond 13190) and <50 GP item enforce 0 tax even if client sent non-zero tax
  const bondSell = normalizeTradePayload({
    rsn: 'r umbl',
    slot: 0,
    itemId: 13190,
    itemName: 'Old school bond',
    state: 'SOLD',
    price: 14_000_000,
    totalQty: 1,
    filledQty: 1,
    spent: 14_000_000,
    tax: 280_000,
    timestamp: TS_2026_BASE + 1000,
  });
  assert.equal(bondSell.kind, 'row');
  if (bondSell.kind === 'row') {
    assert.equal(bondSell.row.tax, 0);
    assert.equal(bondSell.row.net_total, 14_000_000);
  }

  // Auto-computed 2% floor when tax field is omitted (205 GP -> floor(4.1) = 4 GP/item)
  const autoTax = normalizeTradePayload({
    rsn: 'r umbl',
    slot: 3,
    itemId: 565,
    itemName: 'Blood rune',
    state: 'SOLD',
    price: 205,
    totalQty: 1000,
    filledQty: 1000,
    spent: 205_000,
    timestamp: TS_2026_BASE + 2000,
  });
  assert.equal(autoTax.kind, 'row');
  if (autoTax.kind === 'row') {
    assert.equal(autoTax.row.tax, 4_000);
    assert.equal(autoTax.row.net_total, 201_000);
  }

  // Sub-50 GP auto-exempt (49 GP -> 0 tax)
  const sub50 = normalizeTradePayload({
    rsn: 'r umbl',
    slot: 3,
    itemId: 556,
    itemName: 'Air rune',
    state: 'SOLD',
    price: 49,
    totalQty: 1000,
    filledQty: 1000,
    spent: 49_000,
    timestamp: TS_2026_BASE + 3000,
  });
  assert.equal(sub50.kind, 'row');
  if (sub50.kind === 'row') {
    assert.equal(sub50.row.tax, 0);
    assert.equal(sub50.row.net_total, 49_000);
  }
});

test('multi-account RSN isolation: distinct idempotency keys and zero cross-account FIFO bleed', () => {
  const rUmblBuy = normalizeTradePayload({
    source: 'geterminal',
    rsn: 'r umbl',
    slot: 0,
    itemId: 4151,
    itemName: 'Abyssal whip',
    state: 'BOUGHT',
    side: 'buy',
    price: 1_400_000,
    totalQty: 4,
    filledQty: 4,
    spent: 5_600_000,
    tax: 0,
    timestamp: TS_2026_BASE,
  });
  const lilRumbBuy = normalizeTradePayload({
    source: 'geterminal',
    rsn: 'lil rumb',
    slot: 0,
    itemId: 4151,
    itemName: 'Abyssal whip',
    state: 'BOUGHT',
    side: 'buy',
    price: 1_400_000,
    totalQty: 4,
    filledQty: 4,
    spent: 5_600_000,
    tax: 0,
    timestamp: TS_2026_BASE,
  });
  const rUmblSell = normalizeTradePayload({
    source: 'geterminal',
    rsn: 'r umbl',
    slot: 1,
    itemId: 4151,
    itemName: 'Abyssal whip',
    state: 'CANCELLED_SELL',
    side: 'sell',
    price: 1_500_000,
    totalQty: 4,
    filledQty: 2,
    spent: 3_000_000,
    tax: 60_000,
    timestamp: TS_2026_BASE + 60_000,
  });

  assert.equal(rUmblBuy.kind, 'row');
  assert.equal(lilRumbBuy.kind, 'row');
  assert.equal(rUmblSell.kind, 'row');
  if (rUmblBuy.kind === 'row' && lilRumbBuy.kind === 'row' && rUmblSell.kind === 'row') {
    assert.notEqual(rUmblBuy.row.idempotency_key, lilRumbBuy.row.idempotency_key);

    // Exact replay of rUmblSell produces identical idempotency key; +1ms produces distinct key
    const rUmblSellReplay = normalizeTradePayload({
      source: 'geterminal',
      rsn: 'r umbl',
      slot: 1,
      itemId: 4151,
      itemName: 'Abyssal whip',
      state: 'CANCELLED_SELL',
      side: 'sell',
      price: 1_500_000,
      totalQty: 4,
      filledQty: 2,
      spent: 3_000_000,
      tax: 60_000,
      timestamp: TS_2026_BASE + 60_000,
    });
    const rUmblSellNextMs = normalizeTradePayload({
      source: 'geterminal',
      rsn: 'r umbl',
      slot: 1,
      itemId: 4151,
      itemName: 'Abyssal whip',
      state: 'CANCELLED_SELL',
      side: 'sell',
      price: 1_500_000,
      totalQty: 4,
      filledQty: 2,
      spent: 3_000_000,
      tax: 60_000,
      timestamp: TS_2026_BASE + 60_001,
    });
    assert.equal(rUmblSellReplay.kind, 'row');
    assert.equal(rUmblSellNextMs.kind, 'row');
    if (rUmblSellReplay.kind === 'row' && rUmblSellNextMs.kind === 'row') {
      assert.equal(rUmblSell.row.idempotency_key, rUmblSellReplay.row.idempotency_key);
      assert.notEqual(rUmblSell.row.idempotency_key, rUmblSellNextMs.row.idempotency_key);
    }

    // Feed all normalized rows into FIFO engine -> r umbl matches 2 (leaving 2 open), lil rumb untouched (4 open)
    const toEngineTx = (row: typeof rUmblBuy.row, id: string): EngineTransaction => ({
      id,
      externalEventId: row.idempotency_key,
      source: row.db_source,
      accountName: row.account_name,
      side: row.side,
      offerState: row.raw_state,
      slot: row.slot,
      itemId: row.item_id,
      itemName: row.item_name,
      quantity: row.quantity,
      totalOfferQty: row.max_quantity,
      unitPrice: row.unit_price,
      grossTotal: row.gross_total,
      taxTotal: row.tax,
      netTotal: row.net_total,
      remainingQty: row.remaining_qty,
      occurredAt: row.occurred_at,
    });

    const fifo = matchTransactionsFifo([
      toEngineTx(rUmblBuy.row, 'tx-r-buy'),
      toEngineTx(lilRumbBuy.row, 'tx-l-buy'),
      toEngineTx(rUmblSell.row, 'tx-r-sell'),
    ]);

    assert.equal(fifo.summary.matchedCount, 1);
    assert.equal(fifo.summary.needsReviewCount, 0);
    // Sell net = 2,940,000; Buy cost for 2 @ 1,400,000 = 2,800,000 -> Profit = +140,000
    assert.equal(fifo.summary.realizedProfit, 140_000);
    assert.equal(fifo.summary.totalTaxPaid, 60_000);

    const lilBuyAfter = fifo.transactions.find((t) => t.id === 'tx-l-buy');
    const rBuyAfter = fifo.transactions.find((t) => t.id === 'tx-r-buy');
    assert.equal(lilBuyAfter?.remainingQty, 4);
    assert.equal(rBuyAfter?.remainingQty, 2);
  }
});

test('normalizeTradePayload rejects conflicting RSN/accountName, mismatched side, and invalid fields', () => {
  const conflict = normalizeTradePayload({
    rsn: 'r umbl',
    accountName: 'lil rumb',
    slot: 0,
    itemId: 4151,
    itemName: 'Abyssal whip',
    state: 'BOUGHT',
    price: 1_500_000,
    totalQty: 1,
    filledQty: 1,
    spent: 1_500_000,
    timestamp: TS_2026_BASE,
  });
  assert.equal(conflict.kind, 'error');

  const wrongSide = normalizeTradePayload({
    rsn: 'r umbl',
    slot: 0,
    itemId: 4151,
    itemName: 'Abyssal whip',
    state: 'BOUGHT',
    side: 'sell',
    price: 1_500_000,
    totalQty: 1,
    filledQty: 1,
    spent: 1_500_000,
    timestamp: TS_2026_BASE,
  });
  assert.equal(wrongSide.kind, 'error');

  const badTotalQty = normalizeTradePayload({
    rsn: 'r umbl',
    slot: 0,
    itemId: 4151,
    itemName: 'Abyssal whip',
    state: 'SOLD',
    price: 1_500_000,
    totalQty: 1,
    filledQty: 5,
    spent: 7_500_000,
    timestamp: TS_2026_BASE,
  });
  assert.equal(badTotalQty.kind, 'error');

  const excessiveTax = normalizeTradePayload({
    rsn: 'r umbl',
    slot: 0,
    itemId: 4151,
    itemName: 'Abyssal whip',
    state: 'SOLD',
    price: 1_500_000,
    totalQty: 1,
    filledQty: 1,
    spent: 1_500_000,
    tax: 2_000_000,
    timestamp: TS_2026_BASE,
  });
  assert.equal(excessiveTax.kind, 'error');
});

test('normalizeTradePayload computes mobile_manual tax, <50 GP exemption, exempt item IDs, and taxExempt override', () => {
  const normalSell = normalizeTradePayload({
    source: 'mobile_manual',
    clientRequestId: '11111111-2222-3333-4444-555555555555',
    side: 'sell',
    itemId: 4151,
    itemName: 'Abyssal whip',
    quantity: 2,
    unitPrice: 1_500_000,
    occurredAt: '2026-11-28T06:40:00.000Z',
  });
  assert.equal(normalSell.kind, 'row');
  if (normalSell.kind === 'row') {
    assert.equal(normalSell.row.db_source, 'mobile');
    assert.equal(normalSell.row.idempotency_key, 'mobile_manual:11111111-2222-3333-4444-555555555555');
    assert.equal(normalSell.row.gross_total, 3_000_000);
    assert.equal(normalSell.row.tax, 60_000);
    assert.equal(normalSell.row.net_total, 2_940_000);
  }

  const cheapSell = normalizeTradePayload({
    source: 'mobile_manual',
    clientRequestId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    side: 'sell',
    itemId: 556,
    itemName: 'Air rune',
    quantity: 10_000,
    unitPrice: 5,
    occurredAt: '2026-11-28T06:40:00.000Z',
  });
  assert.equal(cheapSell.kind, 'row');
  if (cheapSell.kind === 'row') {
    assert.equal(cheapSell.row.tax, 0);
    assert.equal(cheapSell.row.net_total, 50_000);
  }

  // Exempt item ID (Old school bond 13190) pays 0 tax even without explicit taxExempt: true
  const bondAutoExempt = normalizeTradePayload({
    source: 'mobile_manual',
    clientRequestId: 'ffffffff-2222-3333-4444-555555555555',
    side: 'sell',
    itemId: 13190,
    itemName: 'Old school bond',
    quantity: 1,
    unitPrice: 14_000_000,
    occurredAt: '2026-11-28T06:40:00.000Z',
  });
  assert.equal(bondAutoExempt.kind, 'row');
  if (bondAutoExempt.kind === 'row') {
    assert.equal(bondAutoExempt.row.tax, 0);
    assert.equal(bondAutoExempt.row.net_total, 14_000_000);
  }
});

test('fetchAllPages paginates past PostgREST 1,000-row cap cleanly and propagates errors', async () => {
  const dataset = Array.from({ length: 2350 }, (_, i) => i + 1);
  const ranges: Array<[number, number]> = [];

  const all = await fetchAllPages<number>(async (from, to) => {
    ranges.push([from, to]);
    return { data: dataset.slice(from, to + 1), error: null };
  }, 1000);

  assert.equal(all.length, 2350);
  assert.equal(all[0], 1);
  assert.equal(all[2349], 2350);
  assert.deepEqual(ranges, [
    [0, 999],
    [1000, 1999],
    [2000, 2999],
  ]);

  // Exact multiple of pageSize terminates on trailing empty page
  const exactDataset = Array.from({ length: 2000 }, (_, i) => i);
  const exactRanges: Array<[number, number]> = [];
  const exactAll = await fetchAllPages<number>(async (from, to) => {
    exactRanges.push([from, to]);
    return { data: exactDataset.slice(from, to + 1), error: null };
  }, 1000);
  assert.equal(exactAll.length, 2000);
  assert.deepEqual(exactRanges, [
    [0, 999],
    [1000, 1999],
    [2000, 2999],
  ]);

  await assert.rejects(
    () => fetchAllPages(async () => ({ data: null, error: { message: 'boom' } }), 1000),
    /boom/
  );
});

test('trade-ingest rejects >32-bit itemId, strips unknown raw_payload keys, and accepts case-insensitive bearer', () => {
  assert.equal(verifyBearerToken('bearer my-secret-token', 'my-secret-token'), true);
  assert.equal(verifyBearerToken('BEARER   my-secret-token ', 'my-secret-token'), true);

  const overflowMobile = normalizeTradePayload({
    source: 'mobile_manual',
    clientRequestId: 'req-12345678',
    side: 'buy',
    itemId: 2_147_483_648,
    itemName: 'Overflow',
    quantity: 1,
    unitPrice: 100,
  });
  assert.equal(overflowMobile.kind, 'error');

  const overflowGt = normalizeTradePayload({
    source: 'geterminal',
    slot: 0,
    itemId: 3_000_000_000,
    itemName: 'Overflow',
    state: 'BOUGHT',
    price: 100,
    filledQty: 1,
    spent: 100,
    timestamp: TS_2026_BASE,
  });
  assert.equal(overflowGt.kind, 'error');

  const overflowEl = normalizeTradePayload({
    date: '2026-11-27',
    time: '20:00:00',
    state: 'BOUGHT',
    slot: 0,
    item: 2_147_483_648,
    qty: 1,
    worth: 100,
    offer: 100,
    itemName: 'Overflow',
    tax: 0,
  });
  assert.equal(overflowEl.kind, 'error');

  const withExtraJunk = normalizeTradePayload({
    source: 'geterminal',
    slot: 0,
    itemId: 4151,
    itemName: 'Abyssal whip',
    state: 'BOUGHT',
    price: 1_500_000,
    filledQty: 1,
    spent: 1_500_000,
    timestamp: TS_2026_BASE,
    hugeUnwantedBlob: 'x'.repeat(10_000),
  });
  assert.equal(withExtraJunk.kind, 'row');
  if (withExtraJunk.kind === 'row') {
    assert.equal('hugeUnwantedBlob' in withExtraJunk.row.raw_payload, false);
  }
});

test('fetchAllPagesWithMeta enforces maxPages ceiling and recomputeFifoForBuckets invokes atomic RPC', async () => {
  const res = await fetchAllPagesWithMeta<number>(
    async (from, to) => ({
      data: Array.from({ length: to - from + 1 }, (_, i) => from + i),
      error: null,
    }),
    { pageSize: 100, maxPages: 3 }
  );
  assert.equal(res.rows.length, 300);
  assert.equal(res.truncated, true);

  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const fakeSupabase = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      return {
        data: {
          matchesCreated: 2,
          needsReviewCount: 1,
          realizedProfit: 50_000,
          totalTaxPaid: 2_000,
        },
        error: null,
      };
    },
  };

  const summary = await recomputeFifoForBuckets(
    fakeSupabase as unknown as Parameters<typeof recomputeFifoForBuckets>[0],
    [
      { accountName: 'Main', itemId: 4151 },
      { accountName: 'Main', itemId: 4151 }, // deduped bucket
    ]
  );
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].fn, 'recompute_fifo_bucket');
  assert.deepEqual(rpcCalls[0].args, { p_account_name: 'Main', p_item_id: 4151 });
  assert.equal(summary.matchesCreated, 2);
  assert.equal(summary.realizedProfit, 50_000);
});
