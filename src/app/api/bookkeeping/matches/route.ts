import { NextRequest, NextResponse } from 'next/server';
import { enforceSensitiveRouteAuth } from '@/lib/auth';
import {
  buildBookkeepingMatchesResponse,
  createEmptyAccountSummary,
  type BookkeepingMatchesResponse,
  type LedgerMatchItem,
  type LedgerOpenBuyItem,
} from '@/lib/ledger-summary';
import {
  fetchAllPagesWithMeta,
  getSupabaseAdmin,
  POSTGREST_PAGE_SIZE,
} from '@/lib/supabase-fifo';

export const runtime = 'nodejs';

interface RawDbMatchRow {
  id: string;
  account_name: string;
  item_id: number;
  item_name: string;
  buy_transaction_id: string | null;
  sell_transaction_id: string;
  quantity: number | string;
  buy_cost_total: number | string | null;
  sell_gross_total: number | string;
  tax_total: number | string;
  sell_net_total: number | string;
  net_profit: number | string | null;
  status: 'matched' | 'needs_review' | 'confirmed' | 'ignored';
  review_reason: string | null;
  opened_at: string | null;
  closed_at: string;
  resolved_at: string | null;
}

interface RawDbOpenBuyRow {
  id: string;
  account_name: string;
  item_id: number;
  item_name: string;
  quantity: number | string;
  remaining_qty: number | string;
  unit_price: number | string;
  net_total: number | string;
  occurred_at: string;
}

const MAX_PAGES = 10; // 10 * 1,000 = 10,000 rows per collection
const VALID_STATUS_FILTERS = new Set(['all', 'matched', 'confirmed', 'needs_review', 'ignored']);

export async function GET(req: NextRequest) {
  const auth = await enforceSensitiveRouteAuth({ method: req.method, headers: req.headers });
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error, message: auth.message },
      { status: auth.status, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const accountParam = req.nextUrl.searchParams.get('account')?.trim();
  const requestedAccount = accountParam && accountParam !== 'all' ? accountParam : 'all';

  const scopeParam = req.nextUrl.searchParams.get('scope')?.trim().toLowerCase();
  const filterAccountInDb = requestedAccount !== 'all' && scopeParam === 'account';

  const statusParam = req.nextUrl.searchParams.get('status')?.trim().toLowerCase();
  if (statusParam && !VALID_STATUS_FILTERS.has(statusParam)) {
    return NextResponse.json(
      { error: 'status must be one of all, matched, confirmed, needs_review, ignored' },
      { status: 400 }
    );
  }
  const statusFilter = statusParam && statusParam !== 'all' ? statusParam : null;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    const emptyTotal = createEmptyAccountSummary('ALL');
    const emptySelected =
      requestedAccount === 'all' ? emptyTotal : createEmptyAccountSummary(requestedAccount);
    const payload: BookkeepingMatchesResponse & { truncated: boolean } = {
      configured: false,
      selectedAccount: requestedAccount,
      accounts: [],
      totalSummary: emptyTotal,
      accountSummaries: [],
      summary: emptySelected,
      needsReview: [],
      completedMatches: [],
      openBuys: [],
      truncated: false,
    };
    return NextResponse.json(payload, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  }

  try {
    const [matchesRes, openBuysRes] = await Promise.all([
      fetchAllPagesWithMeta<RawDbMatchRow>(
        (from, to) => {
          let query = supabase
            .from('trade_matches')
            .select(
              'id, account_name, item_id, item_name, buy_transaction_id, sell_transaction_id, quantity, buy_cost_total, sell_gross_total, tax_total, sell_net_total, net_profit, status, review_reason, opened_at, closed_at, resolved_at'
            );
          if (filterAccountInDb) {
            query = query.eq('account_name', requestedAccount);
          }
          return query
            .order('closed_at', { ascending: false })
            .order('id', { ascending: false })
            .range(from, to);
        },
        { pageSize: POSTGREST_PAGE_SIZE, maxPages: MAX_PAGES }
      ),
      fetchAllPagesWithMeta<RawDbOpenBuyRow>(
        (from, to) => {
          let query = supabase
            .from('transactions')
            .select(
              'id, account_name, item_id, item_name, quantity, remaining_qty, unit_price, net_total, occurred_at'
            )
            .eq('side', 'buy')
            .gt('remaining_qty', 0);
          if (filterAccountInDb) {
            query = query.eq('account_name', requestedAccount);
          }
          return query
            .order('occurred_at', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to);
        },
        { pageSize: POSTGREST_PAGE_SIZE, maxPages: MAX_PAGES }
      ),
    ]);

    const allMatches: LedgerMatchItem[] = matchesRes.rows.map((row) => ({
      id: row.id,
      accountName: row.account_name,
      itemId: row.item_id,
      itemName: row.item_name,
      buyTransactionId: row.buy_transaction_id,
      sellTransactionId: row.sell_transaction_id,
      quantity: Number(row.quantity),
      buyCostTotal: row.buy_cost_total !== null ? Number(row.buy_cost_total) : null,
      sellGrossTotal: Number(row.sell_gross_total),
      taxTotal: Number(row.tax_total),
      sellNetTotal: Number(row.sell_net_total),
      netProfit: row.net_profit !== null ? Number(row.net_profit) : null,
      status: row.status,
      reviewReason: row.review_reason,
      openedAt: row.opened_at,
      closedAt: row.closed_at,
      resolvedAt: row.resolved_at,
    }));

    const allOpenBuys: LedgerOpenBuyItem[] = openBuysRes.rows.map((row) => ({
      id: row.id,
      accountName: row.account_name,
      itemId: row.item_id,
      itemName: row.item_name,
      quantity: Number(row.quantity),
      remainingQty: Number(row.remaining_qty),
      unitPrice: Number(row.unit_price),
      netTotal: Number(row.net_total),
      occurredAt: row.occurred_at,
    }));

    const response = buildBookkeepingMatchesResponse({
      allMatches,
      allOpenBuys,
      requestedAccount,
    });

    if (statusFilter) {
      response.needsReview = response.needsReview.filter((m) => m.status === statusFilter);
      response.completedMatches = response.completedMatches.filter(
        (m) => m.status === statusFilter
      );
    }

    const truncated = matchesRes.truncated || openBuysRes.truncated;

    return NextResponse.json(
      { ...response, truncated },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    console.error(
      'GET /api/bookkeeping/matches failed:',
      err instanceof Error ? err.message : String(err)
    );
    return NextResponse.json(
      { error: 'Failed to load bookkeeping matches' },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
