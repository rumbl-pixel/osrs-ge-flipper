import { NextRequest, NextResponse } from 'next/server';
import { verifySecretTimingSafe } from '@/lib/auth';
import { fetchAllPagesWithMeta, getSupabaseAdmin } from '@/lib/supabase-fifo';

export const runtime = 'nodejs';

const SHARE_ACCOUNT = 'r umbl';
const TOP_WIN_RATE_LIMIT = 20;

interface RawSlotRow {
  slot: number | null;
  item_id: number;
  item_name: string;
  quantity: number | string;
  remaining_qty: number | string;
  unit_price: number | string;
  net_total: number | string;
  occurred_at: string;
}

interface RawMatchRow {
  item_id: number;
  item_name: string;
  net_profit: number | string | null;
  status: string;
}

interface ActiveSlot {
  slot: number | null;
  itemId: number;
  itemName: string;
  quantity: number;
  remainingQty: number;
  unitPrice: number;
  netTotal: number;
  occurredAt: string;
}

interface TopWinRate {
  itemId: number;
  itemName: string;
  matches: number;
  wins: number;
  winRate: number;
  netProfit: number;
}

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('token');
  const expected = process.env.SHARE_READ_TOKEN?.trim();

  if (!expected) {
    return NextResponse.json(
      { error: 'SHARE_READ_TOKEN is not configured' },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  if (!(await verifySecretTimingSafe(token, expected))) {
    return NextResponse.json(
      { error: 'Invalid or missing share token' },
      { status: 401, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  try {
    const [slotsRes, matchesRes] = await Promise.all([
      fetchAllPagesWithMeta<RawSlotRow>(
        (from, to) =>
          supabase
            .from('transactions')
            .select(
              'slot, item_id, item_name, quantity, remaining_qty, unit_price, net_total, occurred_at'
            )
            .eq('account_name', SHARE_ACCOUNT)
            .eq('side', 'buy')
            .gt('remaining_qty', 0)
            .order('slot', { ascending: true })
            .order('occurred_at', { ascending: true })
            .range(from, to),
        { pageSize: 1000, maxPages: 1 }
      ),
      fetchAllPagesWithMeta<RawMatchRow>(
        (from, to) =>
          supabase
            .from('trade_matches')
            .select('item_id, item_name, net_profit, status')
            .eq('account_name', SHARE_ACCOUNT)
            .in('status', ['matched', 'confirmed'])
            .order('closed_at', { ascending: false })
            .range(from, to),
        { pageSize: 1000, maxPages: 50 }
      ),
    ]);

    const activeSlots: ActiveSlot[] = slotsRes.rows.map((row) => ({
      slot: row.slot ?? null,
      itemId: row.item_id,
      itemName: row.item_name,
      quantity: Number(row.quantity),
      remainingQty: Number(row.remaining_qty),
      unitPrice: Number(row.unit_price),
      netTotal: Number(row.net_total),
      occurredAt: row.occurred_at,
    }));

    const itemStats = new Map<
      number,
      { itemName: string; matches: number; wins: number; netProfit: number }
    >();
    for (const row of matchesRes.rows) {
      const profit = row.net_profit !== null ? Number(row.net_profit) : 0;
      let stat = itemStats.get(row.item_id);
      if (!stat) {
        stat = { itemName: row.item_name, matches: 0, wins: 0, netProfit: 0 };
        itemStats.set(row.item_id, stat);
      }
      stat.matches += 1;
      stat.netProfit += profit;
      if (profit > 0) stat.wins += 1;
    }

    const topWinRates: TopWinRate[] = Array.from(itemStats.entries())
      .map(([itemId, stat]) => ({
        itemId,
        itemName: stat.itemName,
        matches: stat.matches,
        wins: stat.wins,
        winRate: stat.matches > 0 ? stat.wins / stat.matches : 0,
        netProfit: stat.netProfit,
      }))
      .sort((a, b) => b.winRate - a.winRate || b.netProfit - a.netProfit || b.wins - a.wins)
      .slice(0, TOP_WIN_RATE_LIMIT);

    return NextResponse.json(
      {
        updatedAt: new Date().toISOString(),
        account: SHARE_ACCOUNT,
        activeSlots,
        topWinRates,
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    console.error(
      'GET /api/share failed:',
      err instanceof Error ? err.message : String(err)
    );
    return NextResponse.json(
      { error: 'Failed to load share state' },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
