import { createHash, timingSafeEqual } from 'node:crypto';
import { calculateGeTax } from '../config/ge-tax-rules.ts';
import type { BookkeepingEventSource } from './bookkeeping-engine.ts';

export type TradeSource = 'geterminal' | 'exchange_logger' | 'mobile_manual' | 'mobile';
export type TradeSide = 'buy' | 'sell';

export const DEFAULT_LOG_TZ_OFFSET = '+08:00'; // Perth AWST
export const GETERMINAL_SOURCE_VERSION = 'geterminal-runelite@0.1.0';
export const EXCHANGE_LOGGER_SOURCE_VERSION = 'exchange-logger@1.0';
export const MOBILE_MANUAL_SOURCE_VERSION = 'mobile-manual@1.0';

const GE_TAX_CAP_PER_ITEM = 5_000_000;
export const MAX_PG_INT32 = 2_147_483_647;
export const MAX_ACCOUNT_NAME_LEN = 64;
export const MAX_ITEM_NAME_LEN = 128;
export const MAX_CLIENT_REQUEST_ID_LEN = 128;
const MAX_RAW_PAYLOAD_STRING_LEN = 256;

const ALLOWED_RAW_PAYLOAD_KEYS = new Set([
  'source',
  'rsn',
  'accountName',
  'clientRequestId',
  'side',
  'state',
  'slot',
  'itemId',
  'item',
  'itemName',
  'quantity',
  'qty',
  'max',
  'totalQty',
  'filledQty',
  'unitPrice',
  'price',
  'offer',
  'worth',
  'spent',
  'tax',
  'taxExempt',
  'taxExemptOverride',
  'occurredAt',
  'timestamp',
  'date',
  'time',
  'tzOffset',
]);

function sanitizeTradeRawPayload(obj: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const key of ALLOWED_RAW_PAYLOAD_KEYS) {
    if (!(key in obj)) continue;
    const val = obj[key];
    if (val === null || typeof val === 'boolean' || typeof val === 'number') {
      clean[key] = val;
    } else if (typeof val === 'string') {
      clean[key] =
        val.length > MAX_RAW_PAYLOAD_STRING_LEN
          ? val.slice(0, MAX_RAW_PAYLOAD_STRING_LEN)
          : val;
    }
  }
  return clean;
}

const TERMINAL_STATES = {
  BOUGHT: 'buy',
  CANCELLED_BUY: 'buy',
  SOLD: 'sell',
  CANCELLED_SELL: 'sell',
} as const;

export interface TradeInsertRow {
  /** Deterministic external event ID persisted to raw_events.external_event_id. */
  idempotency_key: string;
  /** Logical ingest source tag. */
  source: TradeSource;
  /** Postgres public.event_source enum value ('exchange_logger' | 'mobile'). */
  db_source: BookkeepingEventSource;
  /** Version tag persisted to raw_events.source_version. */
  source_version: string;
  account_name: string;
  side: TradeSide;
  raw_state: string | null;
  slot: number | null;
  item_id: number;
  item_name: string;
  quantity: number;
  max_quantity: number | null;
  offer_price: number | null;
  unit_price: number;
  gross_total: number;
  tax: number;
  net_total: number;
  remaining_qty: number;
  occurred_at: string;
  raw_payload: Record<string, unknown>;
}

export type NormalizeTradeResult =
  | { kind: 'row'; row: TradeInsertRow }
  | { kind: 'ignored'; reason: string }
  | { kind: 'error'; error: string };

export function verifyBearerToken(
  authHeader: string | null,
  expectedToken: string | undefined
): boolean {
  if (!expectedToken || !authHeader) {
    return false;
  }
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) {
    return false;
  }
  const provided = match[1].trim();
  const expected = expectedToken.trim();
  if (!provided || !expected) {
    return false;
  }
  // Hash both values to fixed 32-byte digests so neither token content nor length leaks via timing
  const providedHash = createHash('sha256').update(provided, 'utf8').digest();
  const expectedHash = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(providedHash, expectedHash);
}

function isNonNegSafeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

function isPosSafeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}

function isPosPgInt32(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= MAX_PG_INT32;
}

function parseLogTimestamp(date: string, time: string, tzOffset: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}:\d{2}$/.test(time)) {
    return null;
  }
  if (!/^(Z|[+-]\d{2}:\d{2})$/.test(tzOffset)) {
    return null;
  }
  const parsed = new Date(`${date}T${time}${tzOffset}`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function parseFlexibleTimestamp(obj: Record<string, unknown>): string | null {
  if (typeof obj.timestamp === 'number' && Number.isSafeInteger(obj.timestamp) && obj.timestamp > 0) {
    const parsed = new Date(obj.timestamp);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  if (typeof obj.timestamp === 'string' && obj.timestamp.trim().length > 0) {
    const parsed = new Date(obj.timestamp.trim());
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  if (typeof obj.occurredAt === 'string' && obj.occurredAt.trim().length > 0) {
    const parsed = new Date(obj.occurredAt.trim());
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  if (typeof obj.date === 'string' && typeof obj.time === 'string') {
    const resolvedOffset =
      typeof obj.tzOffset === 'string' ? obj.tzOffset : DEFAULT_LOG_TZ_OFFSET;
    return parseLogTimestamp(obj.date, obj.time, resolvedOffset);
  }
  return null;
}

function resolveAccountName(
  obj: Record<string, unknown>
): { ok: true; accountName: string } | { ok: false; error: string } {
  const rsn = typeof obj.rsn === 'string' ? obj.rsn.trim() : '';
  const accountName = typeof obj.accountName === 'string' ? obj.accountName.trim() : '';

  if (rsn.length > MAX_ACCOUNT_NAME_LEN || accountName.length > MAX_ACCOUNT_NAME_LEN) {
    return {
      ok: false,
      error: `rsn/accountName must be at most ${MAX_ACCOUNT_NAME_LEN} characters`,
    };
  }

  if (rsn && accountName && rsn !== accountName) {
    return { ok: false, error: 'Conflicting rsn and accountName values' };
  }

  return { ok: true, accountName: rsn || accountName || 'main' };
}

function isGeTerminalPayload(obj: Record<string, unknown>): boolean {
  if (obj.source === 'geterminal') return true;
  if ('itemId' in obj && ('filledQty' in obj || 'spent' in obj || 'state' in obj)) {
    return true;
  }
  return false;
}

export function normalizeTradePayload(raw: unknown): NormalizeTradeResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { kind: 'error', error: 'Trade entry must be a JSON object' };
  }

  const obj = raw as Record<string, unknown>;
  const accountRes = resolveAccountName(obj);
  if (!accountRes.ok) {
    return { kind: 'error', error: accountRes.error };
  }
  const accountName = accountRes.accountName;

  // 1. Mobile quick-log / manual trade format
  if (obj.source === 'mobile_manual' || obj.source === 'mobile') {
    const {
      clientRequestId,
      side,
      itemId,
      itemName,
      quantity,
      unitPrice,
      occurredAt,
      timestamp,
      taxExempt,
      taxExemptOverride,
    } = obj;

    if (
      typeof clientRequestId !== 'string' ||
      clientRequestId.trim().length < 8 ||
      clientRequestId.trim().length > MAX_CLIENT_REQUEST_ID_LEN
    ) {
      return {
        kind: 'error',
        error: `mobile_manual requires clientRequestId (8–${MAX_CLIENT_REQUEST_ID_LEN} chars)`,
      };
    }
    if (side !== 'buy' && side !== 'sell') {
      return { kind: 'error', error: 'side must be "buy" or "sell"' };
    }
    if (
      !isPosPgInt32(itemId) ||
      typeof itemName !== 'string' ||
      !itemName.trim() ||
      itemName.trim().length > MAX_ITEM_NAME_LEN
    ) {
      return {
        kind: 'error',
        error: `Valid 32-bit itemId and itemName (max ${MAX_ITEM_NAME_LEN} chars) are required`,
      };
    }
    if (!isPosSafeInt(quantity) || !isNonNegSafeInt(unitPrice)) {
      return { kind: 'error', error: 'quantity (>0) and unitPrice (>=0) must be safe integers' };
    }

    const grossTotal = unitPrice * quantity;
    if (!Number.isSafeInteger(grossTotal)) {
      return { kind: 'error', error: 'Total GP exceeds JS safe integer range' };
    }

    let ts: Date;
    if (typeof occurredAt === 'string') {
      ts = new Date(occurredAt);
    } else if (typeof timestamp === 'number' && Number.isSafeInteger(timestamp) && timestamp > 0) {
      ts = new Date(timestamp);
    } else {
      ts = new Date();
    }
    if (Number.isNaN(ts.getTime())) {
      return { kind: 'error', error: 'Invalid occurredAt ISO timestamp' };
    }
    const occurredAtIso = ts.toISOString();

    const exemptOverride = taxExempt === true || taxExemptOverride === true;
    const taxCalc = calculateGeTax({
      side,
      unitPrice,
      quantity,
      itemId,
      occurredAt: occurredAtIso,
    });
    const tax = side === 'sell' && !exemptOverride ? taxCalc.taxTotal : 0;
    const netTotal = grossTotal - tax;

    const sourceTag: TradeSource = obj.source === 'mobile' ? 'mobile' : 'mobile_manual';
    const keyPrefix = sourceTag === 'mobile' ? 'mobile' : 'mobile_manual';

    return {
      kind: 'row',
      row: {
        idempotency_key: `${keyPrefix}:${clientRequestId.trim()}`,
        source: sourceTag,
        db_source: 'mobile',
        source_version: MOBILE_MANUAL_SOURCE_VERSION,
        account_name: accountName,
        side,
        raw_state: null,
        slot: null,
        item_id: itemId,
        item_name: itemName.trim(),
        quantity,
        max_quantity: quantity,
        offer_price: unitPrice,
        unit_price: unitPrice,
        gross_total: grossTotal,
        tax,
        net_total: netTotal,
        remaining_qty: quantity,
        occurred_at: occurredAtIso,
        raw_payload: sanitizeTradeRawPayload(obj),
      },
    };
  }

  // 2. GE Terminal RuneLite plugin format (native or dual-schema with Exchange Logger aliases)
  if (isGeTerminalPayload(obj)) {
    const { state, slot, itemId, itemName, price, totalQty, filledQty, spent, tax } = obj;

    if (typeof state !== 'string') {
      return { kind: 'error', error: 'Missing GE Terminal state' };
    }

    const derivedSide = TERMINAL_STATES[state as keyof typeof TERMINAL_STATES];
    if (!derivedSide) {
      return { kind: 'ignored', reason: `non_terminal_state:${state}` };
    }

    if (obj.side !== undefined && obj.side !== null && obj.side !== derivedSide) {
      return {
        kind: 'error',
        error: `side "${String(obj.side)}" does not match terminal state "${state}"`,
      };
    }

    if (!isNonNegSafeInt(filledQty)) {
      return { kind: 'error', error: 'filledQty must be a non-negative integer' };
    }
    if (filledQty === 0) {
      return { kind: 'ignored', reason: 'zero_qty_cancelled_offer' };
    }

    if (
      !isNonNegSafeInt(slot) ||
      slot > 7 ||
      !isPosPgInt32(itemId) ||
      typeof itemName !== 'string' ||
      !itemName.trim() ||
      itemName.trim().length > MAX_ITEM_NAME_LEN ||
      !isNonNegSafeInt(price)
    ) {
      return { kind: 'error', error: 'Invalid GE Terminal trade fields' };
    }

    if (
      totalQty !== undefined &&
      totalQty !== null &&
      (!isPosSafeInt(totalQty) || totalQty < filledQty)
    ) {
      return { kind: 'error', error: 'totalQty must be an integer >= filledQty' };
    }

    let grossTotal: number;
    if (spent === undefined || spent === null) {
      grossTotal = price * filledQty;
    } else if (!isNonNegSafeInt(spent)) {
      return { kind: 'error', error: 'spent must be a non-negative safe integer' };
    } else {
      grossTotal = spent === 0 && price > 0 ? price * filledQty : spent;
    }

    if (!Number.isSafeInteger(grossTotal)) {
      return { kind: 'error', error: 'Total GP exceeds JS safe integer range' };
    }

    const occurredAt = parseFlexibleTimestamp(obj);
    if (!occurredAt) {
      return { kind: 'error', error: 'Invalid or missing timestamp / occurredAt' };
    }

    const unitPrice = Math.round(grossTotal / filledQty);
    const floorUnitPrice = Math.floor(grossTotal / filledQty);

    let effectiveTax = 0;
    if (derivedSide === 'sell') {
      const taxCalc = calculateGeTax({
        side: 'sell',
        unitPrice: floorUnitPrice,
        quantity: filledQty,
        itemId,
        occurredAt,
      });

      if (tax === undefined || tax === null) {
        effectiveTax = taxCalc.taxTotal;
      } else if (!isNonNegSafeInt(tax)) {
        return { kind: 'error', error: 'tax must be a non-negative safe integer' };
      } else if (tax > grossTotal) {
        return { kind: 'error', error: 'tax cannot exceed gross spent total' };
      } else if (taxCalc.isExempt) {
        effectiveTax = 0;
      } else {
        const maxAllowedTax = GE_TAX_CAP_PER_ITEM * filledQty;
        if (!Number.isSafeInteger(maxAllowedTax)) {
          return { kind: 'error', error: 'Tax cap calculation exceeds JS safe integer range' };
        }
        effectiveTax = Math.min(tax, maxAllowedTax, grossTotal);
      }
    }

    const netTotal = grossTotal - effectiveTax;

    const logicalSource: TradeSource =
      obj.source === 'exchange_logger' ? 'exchange_logger' : 'geterminal';

    const fingerprint = [
      logicalSource,
      accountName,
      occurredAt,
      slot,
      state,
      itemId,
      filledQty,
      grossTotal,
      effectiveTax,
      price,
    ].join('|');

    const idempotencyKey = `gt:${createHash('sha256').update(fingerprint).digest('hex')}`;

    return {
      kind: 'row',
      row: {
        idempotency_key: idempotencyKey,
        source: logicalSource,
        db_source: 'exchange_logger',
        source_version:
          logicalSource === 'exchange_logger'
            ? EXCHANGE_LOGGER_SOURCE_VERSION
            : GETERMINAL_SOURCE_VERSION,
        account_name: accountName,
        side: derivedSide,
        raw_state: state,
        slot,
        item_id: itemId,
        item_name: itemName.trim(),
        quantity: filledQty,
        max_quantity: typeof totalQty === 'number' ? totalQty : null,
        offer_price: price,
        unit_price: unitPrice,
        gross_total: grossTotal,
        tax: effectiveTax,
        net_total: netTotal,
        remaining_qty: filledQty,
        occurred_at: occurredAt,
        raw_payload: sanitizeTradeRawPayload(obj),
      },
    };
  }

  // 3. Legacy Exchange Logger JSON line format
  const { date, time, state, slot, item, itemName, qty, max, worth, offer, tax, tzOffset } = obj;

  if (typeof state !== 'string') {
    return { kind: 'error', error: 'Missing Exchange Logger state' };
  }

  const side = TERMINAL_STATES[state as keyof typeof TERMINAL_STATES];
  if (!side) {
    return { kind: 'ignored', reason: `non_terminal_state:${state}` };
  }

  if (obj.side !== undefined && obj.side !== null && obj.side !== side) {
    return {
      kind: 'error',
      error: `side "${String(obj.side)}" does not match terminal state "${state}"`,
    };
  }

  if (!isNonNegSafeInt(qty)) {
    return { kind: 'error', error: 'qty must be a non-negative integer' };
  }
  if (qty === 0) {
    return { kind: 'ignored', reason: 'zero_qty_cancelled_offer' };
  }

  if (
    typeof date !== 'string' ||
    typeof time !== 'string' ||
    !isNonNegSafeInt(slot) ||
    slot > 7 ||
    !isPosPgInt32(item) ||
    typeof itemName !== 'string' ||
    !itemName.trim() ||
    itemName.trim().length > MAX_ITEM_NAME_LEN ||
    !isNonNegSafeInt(worth) ||
    !isNonNegSafeInt(offer) ||
    !isNonNegSafeInt(tax)
  ) {
    return { kind: 'error', error: 'Invalid Exchange Logger trade fields' };
  }

  if (max !== undefined && max !== null && (!isPosSafeInt(max) || max < qty)) {
    return { kind: 'error', error: 'max must be an integer >= qty' };
  }

  const resolvedOffset = typeof tzOffset === 'string' ? tzOffset : DEFAULT_LOG_TZ_OFFSET;
  const occurredAt = parseLogTimestamp(date, time, resolvedOffset);
  if (!occurredAt) {
    return { kind: 'error', error: 'Invalid date/time/tzOffset format' };
  }

  let effectiveTax = 0;
  if (side === 'sell') {
    const tentativeGross = worth + tax;
    if (!Number.isSafeInteger(tentativeGross)) {
      return { kind: 'error', error: 'gross_total exceeds JS safe integer range' };
    }
    const taxCalc = calculateGeTax({
      side: 'sell',
      unitPrice: Math.floor(tentativeGross / qty),
      quantity: qty,
      itemId: item,
      occurredAt,
    });
    if (taxCalc.isExempt) {
      effectiveTax = 0;
    } else {
      const maxAllowedTax = GE_TAX_CAP_PER_ITEM * qty;
      if (!Number.isSafeInteger(maxAllowedTax)) {
        return { kind: 'error', error: 'Tax cap calculation exceeds JS safe integer range' };
      }
      effectiveTax = Math.min(tax, maxAllowedTax);
    }
  }

  const grossTotal = side === 'buy' ? worth : worth + effectiveTax;
  const netTotal = worth;

  if (!Number.isSafeInteger(grossTotal)) {
    return { kind: 'error', error: 'gross_total exceeds JS safe integer range' };
  }

  const fingerprint = [
    'exchange_logger',
    accountName,
    date,
    time,
    slot,
    state,
    item,
    qty,
    worth,
    effectiveTax,
    offer,
  ].join('|');

  const idempotencyKey = `el:${createHash('sha256').update(fingerprint).digest('hex')}`;

  return {
    kind: 'row',
    row: {
      idempotency_key: idempotencyKey,
      source: 'exchange_logger',
      db_source: 'exchange_logger',
      source_version: EXCHANGE_LOGGER_SOURCE_VERSION,
      account_name: accountName,
      side,
      raw_state: state,
      slot,
      item_id: item,
      item_name: itemName.trim(),
      quantity: qty,
      max_quantity: typeof max === 'number' ? max : null,
      offer_price: offer,
      unit_price: Math.round(grossTotal / qty),
      gross_total: grossTotal,
      tax: effectiveTax,
      net_total: netTotal,
      remaining_qty: qty,
      occurred_at: occurredAt,
      raw_payload: sanitizeTradeRawPayload(obj),
    },
  };
}
