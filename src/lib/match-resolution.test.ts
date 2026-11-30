import test from 'node:test';
import assert from 'node:assert/strict';
import {
  planMatchResolution,
  type OpenBuyLotRecord,
  type ReviewableMatchRecord,
} from './match-resolution.ts';

function makeReviewMatch(overrides: Partial<ReviewableMatchRecord> = {}): ReviewableMatchRecord {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    accountName: 'main',
    itemId: 4151,
    itemName: 'Abyssal whip',
    sellTransactionId: '22222222-2222-4222-8222-222222222222',
    quantity: 10,
    sellGrossTotal: 16_000_000,
    taxTotal: 320_000,
    sellNetTotal: 15_680_000,
    status: 'needs_review',
    closedAt: '2026-11-27T12:00:00Z',
    ...overrides,
  };
}

function makeOpenBuy(overrides: Partial<OpenBuyLotRecord> = {}): OpenBuyLotRecord {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    accountName: 'main',
    itemId: 4151,
    itemName: 'Abyssal whip',
    quantity: 10,
    remainingQty: 10,
    netTotal: 15_000_000,
    occurredAt: '2026-11-27T11:00:00Z',
    ...overrides,
  };
}

test('manual_buy_price confirms match, supports >2.147B prices, and rejects invalid prices', () => {
  const match = makeReviewMatch({
    quantity: 1,
    sellGrossTotal: 3_500_000_000,
    taxTotal: 5_000_000,
    sellNetTotal: 3_495_000_000,
  });

  const plan = planMatchResolution(
    match,
    { action: 'manual_buy_price', buyUnitPrice: 3_400_000_000 },
    undefined,
    '2026-11-27T13:00:00Z'
  );

  assert.equal(plan.targetUpdate.status, 'confirmed');
  assert.equal(plan.targetUpdate.buy_cost_total, 3_400_000_000);
  assert.equal(plan.previewNetProfit, 95_000_000);
  assert.equal(plan.remainderInsert, null);
  assert.equal(plan.buyLotRemainingQty, null);

  assert.throws(
    () => planMatchResolution(match, { action: 'manual_buy_price', buyUnitPrice: -5 }),
    /non-negative/i
  );
});

test('link_buy full cover confirms match and decrements open buy remainingQty', () => {
  const match = makeReviewMatch({ quantity: 10 });
  const buy = makeOpenBuy({ quantity: 25, remainingQty: 25, netTotal: 37_500_000 }); // 1.5M each

  const plan = planMatchResolution(
    match,
    { action: 'link_buy', buyTransactionId: buy.id },
    buy,
    '2026-11-27T13:00:00Z'
  );

  assert.equal(plan.targetUpdate.status, 'confirmed');
  assert.equal(plan.targetUpdate.buy_transaction_id, buy.id);
  assert.equal(plan.targetUpdate.buy_cost_total, 15_000_000);
  assert.equal(plan.targetUpdate.opened_at, buy.occurredAt);
  assert.equal(plan.previewNetProfit, 680_000);
  assert.equal(plan.buyLotRemainingQty, 15);
  assert.equal(plan.remainderInsert, null);
});

test('link_buy partial cover splits gross/tax exactly without rounding leak', () => {
  const match = makeReviewMatch({
    quantity: 10,
    sellGrossTotal: 16_000_003,
    taxTotal: 320_001,
    sellNetTotal: 15_680_002,
  });
  const buy = makeOpenBuy({ quantity: 4, remainingQty: 4, netTotal: 6_000_000 });

  const plan = planMatchResolution(
    match,
    { action: 'link_buy', buyTransactionId: buy.id },
    buy,
    '2026-11-27T13:00:00Z'
  );

  assert.equal(plan.targetUpdate.status, 'confirmed');
  assert.equal(plan.targetUpdate.quantity, 4);
  assert.equal(plan.targetUpdate.buy_cost_total, 6_000_000);
  assert.equal(plan.buyLotRemainingQty, 0);

  assert.ok(plan.remainderInsert !== null);
  assert.equal(plan.remainderInsert.status, 'needs_review');
  assert.equal(plan.remainderInsert.quantity, 6);
  assert.equal(plan.remainderInsert.review_reason, 'unmatched_sell');

  // Exact GP conservation check
  assert.equal(
    (plan.targetUpdate.sell_gross_total ?? 0) + plan.remainderInsert.sell_gross_total,
    match.sellGrossTotal
  );
  assert.equal(
    (plan.targetUpdate.tax_total ?? 0) + plan.remainderInsert.tax_total,
    match.taxTotal
  );
  assert.equal(
    (plan.targetUpdate.sell_net_total ?? 0) + plan.remainderInsert.sell_net_total,
    match.sellNetTotal
  );
});

test('ignore marks match ignored and guards reject invalid state or mismatched lots', () => {
  const match = makeReviewMatch();
  const ignored = planMatchResolution(match, { action: 'ignore' }, undefined, '2026-11-27T13:00:00Z');
  assert.equal(ignored.targetUpdate.status, 'ignored');
  assert.equal(ignored.targetUpdate.review_reason, 'not_a_flip');
  assert.equal(ignored.targetUpdate.buy_cost_total, null);

  assert.throws(
    () => planMatchResolution(makeReviewMatch({ status: 'matched' }), { action: 'ignore' }),
    /needs_review/i
  );

  assert.throws(
    () =>
      planMatchResolution(
        match,
        { action: 'link_buy', buyTransactionId: '33333333-3333-4333-8333-333333333333' },
        makeOpenBuy({ accountName: 'alt' })
      ),
    /account/i
  );

  assert.throws(
    () =>
      planMatchResolution(
        match,
        { action: 'link_buy', buyTransactionId: '33333333-3333-4333-8333-333333333333' },
        makeOpenBuy({ itemId: 565 })
      ),
    /item/i
  );

  assert.throws(
    () =>
      planMatchResolution(
        match,
        { action: 'link_buy', buyTransactionId: '33333333-3333-4333-8333-333333333333' },
        makeOpenBuy({ remainingQty: 0 })
      ),
    /remaining/i
  );
});
