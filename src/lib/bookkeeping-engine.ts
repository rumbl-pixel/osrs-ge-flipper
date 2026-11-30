import { randomUUID } from 'node:crypto';
import {
  calculateGeTax,
  DEFAULT_GE_TAX_RULES,
  type GeTaxRulesConfig,
} from '../config/ge-tax-rules.ts';

export type BookkeepingEventSource = 'flipping_utilities' | 'exchange_logger' | 'mobile';
export type BookkeepingSide = 'buy' | 'sell';
export type BookkeepingMatchStatus = 'matched' | 'needs_review' | 'confirmed' | 'ignored';

const TERMINAL_OFFER_STATES = new Set([
  'BOUGHT',
  'SOLD',
  'CANCELLED_BUY',
  'CANCELLED_SELL',
]);

export interface NormalizedImportEvent {
  externalEventId: string;
  source: BookkeepingEventSource;
  accountName: string;
  side: BookkeepingSide;
  /** Terminal GE offer state ('BOUGHT' | 'SOLD' | 'CANCELLED_BUY' | 'CANCELLED_SELL') or null for manual mobile entries. */
  offerState: string | null;
  slot: number | null;
  itemId: number;
  itemName: string;
  quantity: number;
  totalOfferQty: number | null;
  unitPrice: number;
  occurredAt: string;
  /** Optional explicit pre-computed tax override (e.g. if an upstream log reported exact tax). */
  reportedTaxTotal?: number | null;
}

export interface EngineTransaction {
  id: string;
  externalEventId: string;
  source: BookkeepingEventSource;
  accountName: string;
  side: BookkeepingSide;
  offerState: string | null;
  slot: number | null;
  itemId: number;
  itemName: string;
  quantity: number;
  totalOfferQty: number | null;
  unitPrice: number;
  grossTotal: number;
  taxTotal: number;
  netTotal: number;
  remainingQty: number;
  occurredAt: string;
}

export interface EngineTradeMatch {
  accountName: string;
  itemId: number;
  itemName: string;
  buyTransactionId: string | null;
  sellTransactionId: string;
  quantity: number;
  buyCostTotal: number | null;
  sellGrossTotal: number;
  taxTotal: number;
  sellNetTotal: number;
  netProfit: number | null;
  status: BookkeepingMatchStatus;
  reviewReason: string | null;
  openedAt: string | null;
  closedAt: string;
}

export interface BuildTransactionsResult {
  transactions: EngineTransaction[];
  duplicateCount: number;
  ignoredCount: number;
}

export interface MatchSummary {
  realizedProfit: number;
  totalTaxPaid: number;
  matchedCount: number;
  needsReviewCount: number;
  openBuyLotsCount: number;
}

export interface BookkeepingEngineResult {
  transactions: EngineTransaction[];
  matches: EngineTradeMatch[];
  summary: MatchSummary;
}

/**
 * Converts normalized raw import events into cleaned `transactions` rows:
 * - Deduplicates by `externalEventId` (against both DB history and current batch)
 * - Drops non-terminal states (`BUYING`, `SELLING`, `EMPTY`, `PLACED`) and zero-qty cancellations
 * - Computes deterministic GE tax using the configured ruleset
 */
export function buildTransactionsFromEvents(
  events: readonly NormalizedImportEvent[],
  options: {
    existingExternalIds?: ReadonlySet<string>;
    taxRules?: GeTaxRulesConfig;
  } = {}
): BuildTransactionsResult {
  const seenIds = new Set<string>(options.existingExternalIds ?? []);
  const taxRules = options.taxRules ?? DEFAULT_GE_TAX_RULES;

  const transactions: EngineTransaction[] = [];
  let duplicateCount = 0;
  let ignoredCount = 0;

  for (const ev of events) {
    if (seenIds.has(ev.externalEventId)) {
      duplicateCount += 1;
      continue;
    }

    if (ev.offerState !== null && !TERMINAL_OFFER_STATES.has(ev.offerState)) {
      ignoredCount += 1;
      continue;
    }

    if (!Number.isSafeInteger(ev.quantity) || ev.quantity <= 0) {
      ignoredCount += 1;
      continue;
    }

    if (!Number.isSafeInteger(ev.unitPrice) || ev.unitPrice < 0) {
      ignoredCount += 1;
      continue;
    }

    if (!Number.isSafeInteger(ev.unitPrice * ev.quantity)) {
      ignoredCount += 1;
      continue;
    }

    const taxCalc = calculateGeTax({
      side: ev.side,
      unitPrice: ev.unitPrice,
      quantity: ev.quantity,
      itemId: ev.itemId,
      occurredAt: ev.occurredAt,
      rules: taxRules,
    });

    const taxTotal =
      ev.side === 'sell' &&
      typeof ev.reportedTaxTotal === 'number' &&
      Number.isSafeInteger(ev.reportedTaxTotal) &&
      ev.reportedTaxTotal >= 0 &&
      ev.reportedTaxTotal <= taxCalc.grossTotal
        ? ev.reportedTaxTotal
        : taxCalc.taxTotal;

    const grossTotal = taxCalc.grossTotal;
    const netTotal = grossTotal - taxTotal;

    seenIds.add(ev.externalEventId);
    transactions.push({
      id: randomUUID(),
      externalEventId: ev.externalEventId,
      source: ev.source,
      accountName: ev.accountName.trim() || 'main',
      side: ev.side,
      offerState: ev.offerState,
      slot: ev.slot,
      itemId: ev.itemId,
      itemName: ev.itemName.trim(),
      quantity: ev.quantity,
      totalOfferQty: ev.totalOfferQty,
      unitPrice: ev.unitPrice,
      grossTotal,
      taxTotal,
      netTotal,
      remainingQty: ev.quantity,
      occurredAt: ev.occurredAt,
    });
  }

  return { transactions, duplicateCount, ignoredCount };
}

/** Exact BigInt proportional rounding: Math.round((total * num) / den) without IEEE-754 overflow. */
function scaleIntegerProportion(total: number, num: number, den: number): number {
  if (den <= 0 || num <= 0 || total === 0) return 0;
  if (num === den) return total;
  const t = BigInt(Math.round(total));
  const n = BigInt(Math.round(num));
  const d = BigInt(Math.round(den));
  const product = t * n;
  const rounded =
    product >= 0n ? (product + d / 2n) / d : (product - d / 2n) / d;
  return Number(rounded);
}

/**
 * Pure, deterministic FIFO matching across `(accountName, itemId)` buckets.
 * Never mutates input arrays/objects. Unmatched sell quantities are routed to
 * `status: 'needs_review'` (`reviewReason: 'unmatched_sell'`) instead of guessing.
 */
export function matchTransactionsFifo(
  inputTransactions: readonly EngineTransaction[]
): BookkeepingEngineResult {
  const cloned: EngineTransaction[] = inputTransactions.map((t) => ({ ...t }));

  // Group by (accountName, itemId) so accounts never bleed into each other
  const buckets = new Map<string, EngineTransaction[]>();
  for (const tx of cloned) {
    const key = `${tx.accountName}\0${tx.itemId}`;
    const list = buckets.get(key);
    if (list) list.push(tx);
    else buckets.set(key, [tx]);
  }

  const matches: EngineTradeMatch[] = [];

  for (const bucket of buckets.values()) {
    // Chronological order; buys before sells when timestamps are identical
    bucket.sort((a, b) => {
      const ta = Date.parse(a.occurredAt);
      const tb = Date.parse(b.occurredAt);
      const safeTa = Number.isFinite(ta) ? ta : 0;
      const safeTb = Number.isFinite(tb) ? tb : 0;
      const timeDiff = safeTa - safeTb;
      if (timeDiff !== 0) return timeDiff;
      if (a.side !== b.side) return a.side === 'buy' ? -1 : 1;
      return a.externalEventId.localeCompare(b.externalEventId);
    });

    interface OpenBuyLot {
      tx: EngineTransaction;
      remainingCost: number;
    }

    const openBuys: OpenBuyLot[] = [];
    let buyCursor = 0;

    for (const tx of bucket) {
      if (tx.side === 'buy') {
        if (tx.remainingQty > 0 && tx.quantity > 0) {
          const initialCost =
            tx.remainingQty === tx.quantity
              ? tx.netTotal
              : scaleIntegerProportion(tx.netTotal, tx.remainingQty, tx.quantity);
          openBuys.push({ tx, remainingCost: initialCost });
        }
        continue;
      }

      // Side === 'sell'
      if (tx.remainingQty <= 0 || tx.quantity <= 0) continue;

      let sellRemaining = tx.remainingQty;
      let sellGrossRemaining =
        sellRemaining === tx.quantity
          ? tx.grossTotal
          : scaleIntegerProportion(tx.grossTotal, sellRemaining, tx.quantity);
      let sellTaxRemaining =
        sellRemaining === tx.quantity
          ? tx.taxTotal
          : scaleIntegerProportion(tx.taxTotal, sellRemaining, tx.quantity);

      while (sellRemaining > 0 && buyCursor < openBuys.length) {
        const lot = openBuys[buyCursor];
        if (lot.tx.remainingQty <= 0) {
          buyCursor += 1;
          continue;
        }

        const matchQty = Math.min(sellRemaining, lot.tx.remainingQty);
        const isLastSellChunk = matchQty === sellRemaining;
        const isLastBuyChunk = matchQty === lot.tx.remainingQty;

        const chunkBuyCost = isLastBuyChunk
          ? lot.remainingCost
          : scaleIntegerProportion(lot.remainingCost, matchQty, lot.tx.remainingQty);

        const chunkSellGross = isLastSellChunk
          ? sellGrossRemaining
          : scaleIntegerProportion(sellGrossRemaining, matchQty, sellRemaining);

        const chunkTax = isLastSellChunk
          ? sellTaxRemaining
          : scaleIntegerProportion(sellTaxRemaining, matchQty, sellRemaining);

        const chunkSellNet = chunkSellGross - chunkTax;

        matches.push({
          accountName: tx.accountName,
          itemId: tx.itemId,
          itemName: tx.itemName,
          buyTransactionId: lot.tx.id,
          sellTransactionId: tx.id,
          quantity: matchQty,
          buyCostTotal: chunkBuyCost,
          sellGrossTotal: chunkSellGross,
          taxTotal: chunkTax,
          sellNetTotal: chunkSellNet,
          netProfit: chunkSellNet - chunkBuyCost,
          status: 'matched',
          reviewReason: null,
          openedAt: lot.tx.occurredAt,
          closedAt: tx.occurredAt,
        });

        lot.tx.remainingQty -= matchQty;
        lot.remainingCost -= chunkBuyCost;
        if (lot.tx.remainingQty === 0) {
          buyCursor += 1;
        }

        sellRemaining -= matchQty;
        sellGrossRemaining -= chunkSellGross;
        sellTaxRemaining -= chunkTax;
      }

      // Unmatched sell remainder goes to Confirm/Resolve review queue
      if (sellRemaining > 0) {
        const sellNetRemaining = sellGrossRemaining - sellTaxRemaining;
        matches.push({
          accountName: tx.accountName,
          itemId: tx.itemId,
          itemName: tx.itemName,
          buyTransactionId: null,
          sellTransactionId: tx.id,
          quantity: sellRemaining,
          buyCostTotal: null,
          sellGrossTotal: sellGrossRemaining,
          taxTotal: sellTaxRemaining,
          sellNetTotal: sellNetRemaining,
          netProfit: null,
          status: 'needs_review',
          reviewReason: 'unmatched_sell',
          openedAt: null,
          closedAt: tx.occurredAt,
        });
      }

      tx.remainingQty = 0;
    }
  }

  let realizedProfit = 0;
  let totalTaxPaid = 0;
  let matchedCount = 0;
  let needsReviewCount = 0;

  for (const m of matches) {
    totalTaxPaid += m.taxTotal;
    if (m.status === 'matched' && m.netProfit !== null) {
      realizedProfit += m.netProfit;
      matchedCount += 1;
    } else if (m.status === 'needs_review') {
      needsReviewCount += 1;
    }
  }

  const openBuyLotsCount = cloned.filter(
    (t) => t.side === 'buy' && t.remainingQty > 0
  ).length;

  return {
    transactions: cloned,
    matches,
    summary: {
      realizedProfit,
      totalTaxPaid,
      matchedCount,
      needsReviewCount,
      openBuyLotsCount,
    },
  };
}
