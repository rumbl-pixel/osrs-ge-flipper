import type { BookkeepingMatchStatus } from './bookkeeping-engine.ts';

export interface ReviewableMatchRecord {
  id: string;
  accountName: string;
  itemId: number;
  itemName: string;
  sellTransactionId: string;
  quantity: number;
  sellGrossTotal: number;
  taxTotal: number;
  sellNetTotal: number;
  status: BookkeepingMatchStatus;
  closedAt: string;
}

export interface OpenBuyLotRecord {
  id: string;
  accountName: string;
  itemId: number;
  itemName: string;
  quantity: number;
  remainingQty: number;
  netTotal: number;
  occurredAt: string;
}

export type ResolveMatchAction =
  | { action: 'manual_buy_price'; buyUnitPrice: number }
  | { action: 'link_buy'; buyTransactionId: string }
  | { action: 'ignore' };

export interface MatchUpdatePayload {
  status: 'confirmed' | 'ignored';
  buy_transaction_id?: string | null;
  quantity?: number;
  buy_cost_total?: number | null;
  sell_gross_total?: number;
  tax_total?: number;
  sell_net_total?: number;
  opened_at?: string | null;
  review_reason: string | null;
  resolved_at: string;
}

export interface MatchRemainderInsertPayload {
  account_name: string;
  item_id: number;
  item_name: string;
  buy_transaction_id: null;
  sell_transaction_id: string;
  quantity: number;
  buy_cost_total: null;
  sell_gross_total: number;
  tax_total: number;
  sell_net_total: number;
  status: 'needs_review';
  review_reason: 'unmatched_sell';
  opened_at: null;
  closed_at: string;
}

export interface PlannedMatchResolution {
  targetUpdate: MatchUpdatePayload;
  remainderInsert: MatchRemainderInsertPayload | null;
  buyLotRemainingQty: number | null;
  previewNetProfit: number | null;
}

function scaleIntegerProportion(total: number, num: number, den: number): number {
  if (den <= 0 || num <= 0 || total === 0) return 0;
  if (num === den) return total;
  const t = BigInt(Math.round(total));
  const n = BigInt(Math.round(num));
  const d = BigInt(Math.round(den));
  const product = t * n;
  const rounded = product >= 0n ? (product + d / 2n) / d : (product - d / 2n) / d;
  return Number(rounded);
}

/**
 * Pure resolution planner for `trade_matches` rows in `needs_review` status.
 * Never outputs generated column `net_profit` in DB payloads; Postgres computes it.
 */
export function planMatchResolution(
  match: ReviewableMatchRecord,
  action: ResolveMatchAction,
  openBuyLot?: OpenBuyLotRecord,
  nowIso: string = new Date().toISOString()
): PlannedMatchResolution {
  if (match.status !== 'needs_review') {
    throw new Error(`Match ${match.id} has status "${match.status}" (expected "needs_review")`);
  }
  if (!Number.isSafeInteger(match.quantity) || match.quantity <= 0) {
    throw new Error('Match quantity must be a positive safe integer');
  }

  if (action.action === 'ignore') {
    return {
      targetUpdate: {
        status: 'ignored',
        buy_transaction_id: null,
        buy_cost_total: null,
        review_reason: 'not_a_flip',
        resolved_at: nowIso,
      },
      remainderInsert: null,
      buyLotRemainingQty: null,
      previewNetProfit: null,
    };
  }

  if (action.action === 'manual_buy_price') {
    const { buyUnitPrice } = action;
    if (!Number.isSafeInteger(buyUnitPrice) || buyUnitPrice < 0) {
      throw new Error('buyUnitPrice must be a non-negative safe integer');
    }
    const buyCostTotal = buyUnitPrice * match.quantity;
    if (!Number.isSafeInteger(buyCostTotal)) {
      throw new Error('buyCostTotal exceeds JS safe integer range');
    }

    return {
      targetUpdate: {
        status: 'confirmed',
        buy_cost_total: buyCostTotal,
        review_reason: 'manual_buy_price',
        resolved_at: nowIso,
      },
      remainderInsert: null,
      buyLotRemainingQty: null,
      previewNetProfit: match.sellNetTotal - buyCostTotal,
    };
  }

  // action.action === 'link_buy'
  if (!openBuyLot) {
    throw new Error('Matching open buy lot is required for link_buy');
  }
  if (openBuyLot.id !== action.buyTransactionId) {
    throw new Error('Provided buy lot does not match buyTransactionId');
  }
  if (openBuyLot.accountName !== match.accountName) {
    throw new Error('Buy lot belongs to a different account');
  }
  if (openBuyLot.itemId !== match.itemId) {
    throw new Error('Buy lot belongs to a different item');
  }
  if (!Number.isSafeInteger(openBuyLot.quantity) || openBuyLot.quantity <= 0) {
    throw new Error('Buy lot quantity must be a positive safe integer');
  }
  if (
    !Number.isSafeInteger(openBuyLot.remainingQty) ||
    openBuyLot.remainingQty <= 0 ||
    openBuyLot.remainingQty > openBuyLot.quantity
  ) {
    throw new Error('Buy lot has no valid remaining quantity');
  }

  const matchedQty = Math.min(match.quantity, openBuyLot.remainingQty);
  const buyCostTotal =
    matchedQty === openBuyLot.quantity
      ? openBuyLot.netTotal
      : scaleIntegerProportion(openBuyLot.netTotal, matchedQty, openBuyLot.quantity);

  const buyLotRemainingQty = openBuyLot.remainingQty - matchedQty;

  if (matchedQty === match.quantity) {
    return {
      targetUpdate: {
        status: 'confirmed',
        buy_transaction_id: openBuyLot.id,
        buy_cost_total: buyCostTotal,
        opened_at: openBuyLot.occurredAt,
        review_reason: 'manual_link_buy',
        resolved_at: nowIso,
      },
      remainderInsert: null,
      buyLotRemainingQty,
      previewNetProfit: match.sellNetTotal - buyCostTotal,
    };
  }

  // Partial cover: split sell gross/tax conservatively so sums match original totals
  const confirmedGross = scaleIntegerProportion(match.sellGrossTotal, matchedQty, match.quantity);
  const confirmedTax = scaleIntegerProportion(match.taxTotal, matchedQty, match.quantity);
  const confirmedNet = confirmedGross - confirmedTax;

  const remQty = match.quantity - matchedQty;
  const remGross = match.sellGrossTotal - confirmedGross;
  const remTax = match.taxTotal - confirmedTax;
  const remNet = remGross - remTax;

  return {
    targetUpdate: {
      status: 'confirmed',
      buy_transaction_id: openBuyLot.id,
      quantity: matchedQty,
      buy_cost_total: buyCostTotal,
      sell_gross_total: confirmedGross,
      tax_total: confirmedTax,
      sell_net_total: confirmedNet,
      opened_at: openBuyLot.occurredAt,
      review_reason: 'manual_link_buy',
      resolved_at: nowIso,
    },
    remainderInsert: {
      account_name: match.accountName,
      item_id: match.itemId,
      item_name: match.itemName,
      buy_transaction_id: null,
      sell_transaction_id: match.sellTransactionId,
      quantity: remQty,
      buy_cost_total: null,
      sell_gross_total: remGross,
      tax_total: remTax,
      sell_net_total: remNet,
      status: 'needs_review',
      review_reason: 'unmatched_sell',
      opened_at: null,
      closed_at: match.closedAt,
    },
    buyLotRemainingQty,
    previewNetProfit: confirmedNet - buyCostTotal,
  };
}
