import type { NormalizedImportEvent } from './bookkeeping-engine.ts';

export const MOBILE_QUICK_LOG_VERSION = 'mobile-quick-log@1.0';

export interface MobileTradeInput {
  clientRequestId: string;
  accountName?: string;
  side: 'buy' | 'sell';
  itemId: number;
  itemName: string;
  quantity: number;
  unitPrice: number;
  occurredAt?: string;
  taxExemptOverride?: boolean;
}

export interface ParsedMobileTrade {
  rawEvent: {
    external_event_id: string;
    source: 'mobile';
    account_name: string;
    source_version: string;
    raw_payload: Record<string, unknown>;
  };
  normalized: NormalizedImportEvent;
}

export function parseMobileQuickLogInput(raw: unknown): ParsedMobileTrade {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Request body must be a JSON object');
  }

  const obj = raw as Record<string, unknown>;
  const {
    clientRequestId,
    accountName,
    side,
    itemId,
    itemName,
    quantity,
    unitPrice,
    occurredAt,
    taxExemptOverride,
  } = obj;

  if (typeof clientRequestId !== 'string' || clientRequestId.trim().length < 8) {
    throw new Error('clientRequestId (min 8 chars) is required');
  }

  if (side !== 'buy' && side !== 'sell') {
    throw new Error('side must be "buy" or "sell"');
  }

  if (typeof itemId !== 'number' || !Number.isInteger(itemId) || itemId <= 0) {
    throw new Error('itemId must be a positive integer');
  }

  if (typeof itemName !== 'string' || itemName.trim().length === 0) {
    throw new Error('itemName is required');
  }

  if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity <= 0) {
    throw new Error('quantity must be a positive safe integer');
  }

  if (typeof unitPrice !== 'number' || !Number.isSafeInteger(unitPrice) || unitPrice < 0) {
    throw new Error('unitPrice must be a non-negative safe integer');
  }

  const totalGp = quantity * unitPrice;
  if (!Number.isSafeInteger(totalGp)) {
    throw new Error('Total GP exceeds JS safe integer range');
  }

  const resolvedAccount =
    typeof accountName === 'string' && accountName.trim().length > 0
      ? accountName.trim()
      : 'main';

  const resolvedDate =
    typeof occurredAt === 'string' && occurredAt.trim().length > 0
      ? new Date(occurredAt)
      : new Date();
  if (Number.isNaN(resolvedDate.getTime())) {
    throw new Error('occurredAt must be a valid ISO timestamp');
  }

  const occurredAtIso = resolvedDate.toISOString();
  const externalEventId = `mobile:${clientRequestId.trim()}`;

  return {
    rawEvent: {
      external_event_id: externalEventId,
      source: 'mobile',
      account_name: resolvedAccount,
      source_version: MOBILE_QUICK_LOG_VERSION,
      raw_payload: obj,
    },
    normalized: {
      externalEventId,
      source: 'mobile',
      accountName: resolvedAccount,
      side,
      offerState: null,
      slot: null,
      itemId,
      itemName: itemName.trim(),
      quantity,
      totalOfferQty: quantity,
      unitPrice,
      occurredAt: occurredAtIso,
      reportedTaxTotal: side === 'sell' && taxExemptOverride === true ? 0 : null,
    },
  };
}
