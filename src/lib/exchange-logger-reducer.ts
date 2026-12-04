/**
 * Fold Exchange Logger snapshots into incremental trades.
 *
 * Exchange Logger writes a full snapshot of a GE slot on every change. `qty`,
 * `worth` and `tax` are cumulative for the offer currently in that slot, so a
 * partial fill (3/10) followed by a full fill (10/10) must become two trades of
 * 3 and 7 - not 3 and 10.
 *
 * On sells the plugin has already subtracted the 2% tax from `worth`; `tax` is
 * the withheld amount. Gross proceeds are therefore `worth + tax`.
 */

import type {
  ExchangeLoggerOfferState,
  ExchangeLoggerSnapshot,
} from './exchange-logger-parser.ts';
import { exchangeLoggerSnapshotToIso } from './exchange-logger-parser.ts';

export type ExchangeLoggerSide = 'buy' | 'sell';

/** Terminal state accepted by /api/trades (partial fills are reported as BOUGHT/SOLD). */
export type ExchangeLoggerLedgerState =
  | 'BOUGHT'
  | 'SOLD'
  | 'CANCELLED_BUY'
  | 'CANCELLED_SELL';

export interface ExchangeLoggerSlotState {
  itemId: number;
  itemName: string;
  offer: number | null;
  max: number | null;
  qty: number;
  worth: number;
  tax: number;
  side: ExchangeLoggerSide;
  /** ISO timestamp of the first snapshot seen for this offer. */
  startedAt: string | null;
}

export interface ExchangeLoggerDelta {
  accountName: string;
  slot: number;
  itemId: number;
  itemName: string;
  side: ExchangeLoggerSide;
  quantity: number;
  /** Actual gp moved (gross of tax on sells). */
  grossTotal: number;
  taxTotal: number;
  /** Net gp: gross minus tax on sells, equal to gross on buys. */
  netTotal: number;
  offerPrice: number;
  totalOfferQty: number | null;
  occurredAt: string;
  rawState: ExchangeLoggerOfferState;
  /** Terminal state to send to /api/trades for this incremental fill. */
  ledgerState: ExchangeLoggerLedgerState;
}

export interface ReduceExchangeLoggerOptions {
  accountName: string;
  /** Minutes east of UTC; defaults to the host timezone. */
  tzOffsetMinutes?: number;
  /** Slot state carried over from a previous batch/file (keyed by slot number). */
  initialState?: Record<string, ExchangeLoggerSlotState>;
}

export interface ReduceExchangeLoggerResult {
  deltas: ExchangeLoggerDelta[];
  /** Latest slot state, keyed by slot number, for persisting between batches. */
  slots: Record<string, ExchangeLoggerSlotState>;
  warnings: string[];
}

export function exchangeLoggerSideForState(
  state: ExchangeLoggerOfferState
): ExchangeLoggerSide | null {
  switch (state) {
    case 'BUYING':
    case 'BUY':
    case 'BOUGHT':
    case 'CANCELLED_BUY':
      return 'buy';
    case 'SELLING':
    case 'SELL':
    case 'SOLD':
    case 'CANCELLED_SELL':
      return 'sell';
    default:
      return null;
  }
}

function isSameOffer(
  prev: ExchangeLoggerSlotState,
  snapshot: ExchangeLoggerSnapshot
): boolean {
  if (prev.itemId !== snapshot.itemId) return false;
  if (snapshot.offer !== null && prev.offer !== snapshot.offer) {
    return false;
  }
  if (snapshot.max !== null && prev.max !== snapshot.max) {
    return false;
  }
  // Cumulative counters must never run backwards for the same offer; if they do
  // the slot has been reused (a new offer placed after EMPTY or a cancel).
  if (snapshot.qty < prev.qty) return false;
  if (snapshot.worth < prev.worth) return false;
  if (snapshot.tax < prev.tax) return false;
  return true;
}

export function reduceExchangeLoggerSnapshots(
  snapshots: readonly ExchangeLoggerSnapshot[],
  options: ReduceExchangeLoggerOptions
): ReduceExchangeLoggerResult {
  const warnings: string[] = [];
  const slots: Record<string, ExchangeLoggerSlotState> = {
    ...(options.initialState ?? {}),
  };
  const deltas: ExchangeLoggerDelta[] = [];

  // Stable chronological order; equal timestamps keep file order.
  const ordered = snapshots
    .map((snapshot, index) => ({
      snapshot,
      index,
      occurredAt: exchangeLoggerSnapshotToIso(snapshot, options.tzOffsetMinutes),
    }))
    .sort((a, b) => {
      if (!a.occurredAt || !b.occurredAt) return a.index - b.index;
      return (
        a.occurredAt.localeCompare(b.occurredAt) || a.index - b.index
      );
    });

  for (const entry of ordered) {
    const { snapshot } = entry;
    if (!entry.occurredAt) {
      warnings.push(
        `Skipped slot ${snapshot.slot}: invalid date/time ${snapshot.date} ${snapshot.time}`
      );
      continue;
    }
    const occurredAt = entry.occurredAt;
    const key = String(snapshot.slot);

    if (snapshot.state === 'EMPTY') {
      delete slots[key];
      continue;
    }

    const side = exchangeLoggerSideForState(snapshot.state);
    if (!side) {
      warnings.push(`Skipped slot ${snapshot.slot}: unknown state ${snapshot.state}`);
      continue;
    }

    const prev = slots[key];
    const sameOffer = prev ? isSameOffer(prev, snapshot) : false;
    const baseQty = sameOffer && prev ? prev.qty : 0;
    const baseWorth = sameOffer && prev ? prev.worth : 0;
    const baseTax = sameOffer && prev ? prev.tax : 0;

    const deltaQty = snapshot.qty - baseQty;
    const deltaWorth = snapshot.worth - baseWorth;
    const deltaTax = snapshot.tax - baseTax;

    if (deltaQty < 0 || deltaWorth < 0 || deltaTax < 0) {
      warnings.push(
        `Slot ${snapshot.slot}: negative delta (${deltaQty}/${deltaWorth}/${deltaTax}) ignored`
      );
    } else if (deltaQty > 0) {
      const offerPrice =
        snapshot.offer ??
        prev?.offer ??
        Math.max(0, Math.round(deltaWorth / deltaQty));

      let grossTotal =
        side === 'buy' ? deltaWorth : deltaWorth + deltaTax;
      if (grossTotal <= 0 && offerPrice > 0) {
        // Older CSV logs without worth/tax columns still carry a price.
        grossTotal = offerPrice * deltaQty;
      }
      const netTotal = side === 'buy' ? grossTotal : grossTotal - deltaTax;

      if (!Number.isSafeInteger(grossTotal) || !Number.isSafeInteger(netTotal)) {
        warnings.push(
          `Slot ${snapshot.slot}: GP total exceeds the safe integer range; skipped`
        );
      } else {
        const itemName = snapshot.itemName || prev?.itemName || '';
        if (!itemName) {
          warnings.push(
            `Slot ${snapshot.slot}: item ${snapshot.itemId} has no name in the log`
          );
        }
        deltas.push({
          accountName: options.accountName,
          slot: snapshot.slot,
          itemId: snapshot.itemId,
          itemName,
          side,
          quantity: deltaQty,
          grossTotal,
          taxTotal: Math.min(deltaTax, grossTotal),
          netTotal,
          offerPrice,
          totalOfferQty: snapshot.max ?? prev?.max ?? null,
          occurredAt,
          rawState: snapshot.state,
          ledgerState:
            snapshot.state === 'CANCELLED_BUY' ||
            snapshot.state === 'CANCELLED_SELL'
              ? snapshot.state
              : side === 'buy'
                ? 'BOUGHT'
                : 'SOLD',
        });
      }
    }

    slots[key] = {
      itemId: snapshot.itemId,
      itemName: snapshot.itemName || prev?.itemName || '',
      offer: snapshot.offer ?? prev?.offer ?? null,
      max: snapshot.max ?? prev?.max ?? null,
      qty: snapshot.qty,
      worth: snapshot.worth,
      tax: snapshot.tax,
      side,
      startedAt: sameOffer && prev?.startedAt ? prev.startedAt : occurredAt,
    };
  }

  return { deltas, slots, warnings };
}
