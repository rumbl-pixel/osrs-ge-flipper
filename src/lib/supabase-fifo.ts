import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { matchTransactionsFifo, type EngineTransaction } from './bookkeeping-engine.ts';

const CHUNK_SIZE = 500;
export const POSTGREST_PAGE_SIZE = 1000;
export const DEFAULT_MAX_FETCH_PAGES = 50;

let cachedAdminClient: { url: string; key: string; client: SupabaseClient } | null = null;

export function getSupabaseAdmin(): SupabaseClient | null {
  const url =
    process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return null;

  if (cachedAdminClient && cachedAdminClient.url === url && cachedAdminClient.key === key) {
    return cachedAdminClient.client;
  }

  const client = createClient(url, key, { auth: { persistSession: false } });
  cachedAdminClient = { url, key, client };
  return client;
}

export function chunkArray<T>(items: readonly T[], size = CHUNK_SIZE): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export interface FetchAllPagesOptions {
  pageSize?: number;
  maxPages?: number;
}

export interface FetchAllPagesWithMetaResult<T> {
  rows: T[];
  truncated: boolean;
}

/**
 * Paginates a PostgREST query using inclusive `.range(from, to)` slices until a page
 * returns fewer than `pageSize` rows or reaches `maxPages` (bounded ceiling).
 */
export async function fetchAllPagesWithMeta<T>(
  fetchPage: (
    from: number,
    to: number
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  options?: FetchAllPagesOptions
): Promise<FetchAllPagesWithMetaResult<T>> {
  const pageSize = Math.max(1, options?.pageSize ?? POSTGREST_PAGE_SIZE);
  const maxPages = Math.max(1, options?.maxPages ?? DEFAULT_MAX_FETCH_PAGES);
  const all: T[] = [];
  let offset = 0;
  let truncated = false;

  for (let page = 0; page < maxPages; page += 1) {
    const { data, error } = await fetchPage(offset, offset + pageSize - 1);
    if (error) {
      throw new Error(error.message);
    }
    const rows = data ?? [];
    all.push(...rows);
    if (rows.length < pageSize) {
      return { rows: all, truncated: false };
    }
    offset += rows.length;
    if (page === maxPages - 1) {
      truncated = true;
    }
  }

  return { rows: all, truncated };
}

/**
 * Backwards-compatible wrapper around `fetchAllPagesWithMeta` returning only the row array.
 */
export async function fetchAllPages<T>(
  fetchPage: (
    from: number,
    to: number
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  pageSize = POSTGREST_PAGE_SIZE,
  maxPages = DEFAULT_MAX_FETCH_PAGES
): Promise<T[]> {
  const { rows } = await fetchAllPagesWithMeta(fetchPage, { pageSize, maxPages });
  return rows;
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

function isMissingRpcError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  if (err.code === 'PGRST202' || err.code === '42883') return true;
  const msg = (err.message ?? '').toLowerCase();
  return msg.includes('could not find the function') || msg.includes('does not exist');
}

async function recomputeBucketFallback(
  supabase: SupabaseClient,
  bucket: FifoBucketTarget
): Promise<RecomputeFifoSummary> {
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

  // Group remaining_qty updates by target value to eliminate N+1 per-row UPDATEs
  const origRemainingById = new Map(
    bucketTxRows.map((r) => [r.id, Number(r.remaining_qty)])
  );
  const idsByRemaining = new Map<number, string[]>();
  for (const updatedTx of fifoResult.transactions) {
    if (origRemainingById.get(updatedTx.id) !== updatedTx.remainingQty) {
      const list = idsByRemaining.get(updatedTx.remainingQty) ?? [];
      list.push(updatedTx.id);
      idsByRemaining.set(updatedTx.remainingQty, list);
    }
  }

  for (const [newRemainingQty, ids] of idsByRemaining.entries()) {
    for (const idChunk of chunkArray(ids, CHUNK_SIZE)) {
      const { error: updErr } = await supabase
        .from('transactions')
        .update({ remaining_qty: newRemainingQty })
        .in('id', idChunk);
      if (updErr) {
        throw new Error(`Failed to update remaining_qty: ${updErr.message}`);
      }
    }
  }

  return {
    matchesCreated: fifoResult.summary.matchedCount,
    needsReviewCount: fifoResult.summary.needsReviewCount,
    realizedProfit: fifoResult.summary.realizedProfit,
    totalTaxPaid: fifoResult.summary.totalTaxPaid,
  };
}

/**
 * Recomputes FIFO `trade_matches` for each `(accountName, itemId)` bucket atomically
 * via Postgres `recompute_fifo_bucket` RPC (advisory-locked transaction, single bulk UPDATE),
 * falling back cleanly to batched JS execution if migration 0003 is not yet applied.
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
  let rpcMissingWarned = false;

  for (const bucket of uniqueBuckets.values()) {
    let bucketSummary: RecomputeFifoSummary | null = null;

    if (!rpcMissingWarned && typeof supabase.rpc === 'function') {
      const { data, error } = await supabase.rpc('recompute_fifo_bucket', {
        p_account_name: bucket.accountName,
        p_item_id: bucket.itemId,
      });

      if (!error && data && typeof data === 'object') {
        const res = data as Partial<RecomputeFifoSummary>;
        bucketSummary = {
          matchesCreated: Number(res.matchesCreated ?? 0),
          needsReviewCount: Number(res.needsReviewCount ?? 0),
          realizedProfit: Number(res.realizedProfit ?? 0),
          totalTaxPaid: Number(res.totalTaxPaid ?? 0),
        };
      } else if (isMissingRpcError(error)) {
        rpcMissingWarned = true;
        console.warn(
          'recompute_fifo_bucket RPC not found (apply migration 0003_atomic_fifo_and_hardening.sql); falling back to JS FIFO recompute.'
        );
      } else if (error) {
        throw new Error(`Atomic FIFO recompute failed: ${error.message}`);
      }
    }

    if (!bucketSummary) {
      bucketSummary = await recomputeBucketFallback(supabase, bucket);
    }

    matchesCreated += bucketSummary.matchesCreated;
    needsReviewCount += bucketSummary.needsReviewCount;
    realizedProfit += bucketSummary.realizedProfit;
    totalTaxPaid += bucketSummary.totalTaxPaid;
  }

  return {
    matchesCreated,
    needsReviewCount,
    realizedProfit,
    totalTaxPaid,
  };
}
