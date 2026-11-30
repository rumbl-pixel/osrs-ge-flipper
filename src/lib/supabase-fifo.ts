import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { matchTransactionsFifo, type EngineTransaction } from './bookkeeping-engine.ts';

const CHUNK_SIZE = 500;
export const POSTGREST_PAGE_SIZE = 1000;

export function getSupabaseAdmin(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

export function chunkArray<T>(items: readonly T[], size = CHUNK_SIZE): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Paginates a PostgREST query using inclusive `.range(from, to)` slices until a page
 * returns fewer than `pageSize` rows, preventing silent truncation at PostgREST's 1,000-row cap.
 */
export async function fetchAllPages<T>(
  fetchPage: (
    from: number,
    to: number
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  pageSize = POSTGREST_PAGE_SIZE
): Promise<T[]> {
  const all: T[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await fetchPage(offset, offset + pageSize - 1);
    if (error) {
      throw new Error(error.message);
    }
    const rows = data ?? [];
    all.push(...rows);
    if (rows.length < pageSize) {
      break;
    }
    offset += rows.length;
  }

  return all;
}

interface DbTransactionRow {
  id: string;
  raw_event_id: string;
  source: 'flipping_utilities' | 'exchange_logger' | 'mobile';
  account_name: string;
  side: 'buy' | 'sell';
  offer_state: string | null;
  slot: number | null;
  item_id: number;
  item_name: string;
  quantity: number | string;
  total_offer_qty: number | string | null;
  unit_price: number | string;
  gross_total: number | string;
  tax_total: number | string;
  net_total: number | string;
  remaining_qty: number | string;
  occurred_at: string;
}

export interface FifoBucketTarget {
  accountName: string;
  itemId: number;
}

export interface RecomputeFifoSummary {
  matchesCreated: number;
  needsReviewCount: number;
  realizedProfit: number;
  totalTaxPaid: number;
}

/**
 * Recomputes FIFO `trade_matches` for each `(accountName, itemId)` bucket while
 * preserving any manually `'confirmed'` or `'ignored'` match rows.
 */
export async function recomputeFifoForBuckets(
  supabase: SupabaseClient,
  buckets: readonly FifoBucketTarget[]
): Promise<RecomputeFifoSummary> {
  const uniqueBuckets = new Map<string, FifoBucketTarget>();
  for (const b of buckets) {
    const cleanAccount = b.accountName.trim() || 'main';
    uniqueBuckets.set(`${cleanAccount}\0${b.itemId}`, {
      accountName: cleanAccount,
      itemId: b.itemId,
    });
  }

  let matchesCreated = 0;
  let needsReviewCount = 0;
  let realizedProfit = 0;
  let totalTaxPaid = 0;

  for (const bucket of uniqueBuckets.values()) {
    let bucketTxRows: DbTransactionRow[];
    try {
      bucketTxRows = await fetchAllPages<DbTransactionRow>((from, to) =>
        supabase
          .from('transactions')
          .select(
            'id, raw_event_id, source, account_name, side, offer_state, slot, item_id, item_name, quantity, total_offer_qty, unit_price, gross_total, tax_total, net_total, remaining_qty, occurred_at'
          )
          .eq('account_name', bucket.accountName)
          .eq('item_id', bucket.itemId)
          .order('occurred_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to)
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to load transactions for FIFO: ${msg}`);
    }

    let lockedMatches: Array<{
      buy_transaction_id: string | null;
      sell_transaction_id: string | null;
      quantity: number | string;
    }>;
    try {
      lockedMatches = await fetchAllPages((from, to) =>
        supabase
          .from('trade_matches')
          .select('buy_transaction_id, sell_transaction_id, quantity')
          .eq('account_name', bucket.accountName)
          .eq('item_id', bucket.itemId)
          .in('status', ['confirmed', 'ignored'])
          .order('id', { ascending: true })
          .range(from, to)
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to check locked matches: ${msg}`);
    }

    const lockedConsumedByTx = new Map<string, number>();
    for (const lm of lockedMatches) {
      const qty = Number(lm.quantity);
      if (lm.buy_transaction_id) {
        lockedConsumedByTx.set(
          lm.buy_transaction_id,
          (lockedConsumedByTx.get(lm.buy_transaction_id) ?? 0) + qty
        );
      }
      if (lm.sell_transaction_id) {
        lockedConsumedByTx.set(
          lm.sell_transaction_id,
          (lockedConsumedByTx.get(lm.sell_transaction_id) ?? 0) + qty
        );
      }
    }

    const { error: deleteErr } = await supabase
      .from('trade_matches')
      .delete()
      .eq('account_name', bucket.accountName)
      .eq('item_id', bucket.itemId)
      .in('status', ['matched', 'needs_review']);

    if (deleteErr) {
      throw new Error(`Failed to refresh trade_matches: ${deleteErr.message}`);
    }

    const engineInputs: EngineTransaction[] = bucketTxRows.map((row) => {
        const qty = Number(row.quantity);
        const lockedQty = lockedConsumedByTx.get(row.id) ?? 0;
        return {
          id: row.id,
          externalEventId: row.raw_event_id,
          source: row.source,
          accountName: row.account_name,
          side: row.side,
          offerState: row.offer_state,
          slot: row.slot,
          itemId: row.item_id,
          itemName: row.item_name,
          quantity: qty,
          totalOfferQty: row.total_offer_qty !== null ? Number(row.total_offer_qty) : null,
          unitPrice: Number(row.unit_price),
          grossTotal: Number(row.gross_total),
          taxTotal: Number(row.tax_total),
          netTotal: Number(row.net_total),
          remainingQty: Math.max(0, qty - lockedQty),
          occurredAt: row.occurred_at,
        };
      });

    const fifoResult = matchTransactionsFifo(engineInputs);

    const matchRows = fifoResult.matches.map((m) => ({
      account_name: m.accountName,
      item_id: m.itemId,
      item_name: m.itemName,
      buy_transaction_id: m.buyTransactionId,
      sell_transaction_id: m.sellTransactionId,
      quantity: m.quantity,
      buy_cost_total: m.buyCostTotal,
      sell_gross_total: m.sellGrossTotal,
      tax_total: m.taxTotal,
      sell_net_total: m.sellNetTotal,
      status: m.status,
      review_reason: m.reviewReason,
      opened_at: m.openedAt,
      closed_at: m.closedAt,
    }));

    for (const chunk of chunkArray(matchRows, CHUNK_SIZE)) {
      const { error: matchInsertErr } = await supabase.from('trade_matches').insert(chunk);
      if (matchInsertErr) {
        throw new Error(`Failed to save trade_matches: ${matchInsertErr.message}`);
      }
    }

    const origRemainingById = new Map(
      ((bucketTxRows ?? []) as DbTransactionRow[]).map((r) => [r.id, Number(r.remaining_qty)])
    );
    for (const updatedTx of fifoResult.transactions) {
      if (origRemainingById.get(updatedTx.id) !== updatedTx.remainingQty) {
        const { error: updErr } = await supabase
          .from('transactions')
          .update({ remaining_qty: updatedTx.remainingQty })
          .eq('id', updatedTx.id);
        if (updErr) {
          throw new Error(`Failed to update remaining_qty: ${updErr.message}`);
        }
      }
    }

    matchesCreated += fifoResult.summary.matchedCount;
    needsReviewCount += fifoResult.summary.needsReviewCount;
    realizedProfit += fifoResult.summary.realizedProfit;
    totalTaxPaid += fifoResult.summary.totalTaxPaid;
  }

  return {
    matchesCreated,
    needsReviewCount,
    realizedProfit,
    totalTaxPaid,
  };
}
