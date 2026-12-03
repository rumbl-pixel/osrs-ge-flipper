import { NextRequest, NextResponse } from 'next/server';
import { enforceSensitiveRouteAuth } from '@/lib/auth';
import {
  planMatchResolution,
  type OpenBuyLotRecord,
  type ResolveMatchAction,
  type ReviewableMatchRecord,
} from '@/lib/match-resolution';
import { getSupabaseAdmin } from '@/lib/supabase-fifo';

export const runtime = 'nodejs';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isMissingRpcError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  if (err.code === 'PGRST202' || err.code === '42883') return true;
  const msg = (err.message ?? '').toLowerCase();
  return msg.includes('could not find the function') || msg.includes('does not exist');
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await enforceSensitiveRouteAuth({ method: req.method, headers: req.headers });
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error, message: auth.message },
      { status: auth.status, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase server environment variables are not configured' },
      { status: 503 }
    );
  }

  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: 'Invalid match id' }, { status: 400 });
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
  }
  const body = rawBody as Record<string, unknown>;

  let action: ResolveMatchAction;
  if (body.action === 'ignore') {
    action = { action: 'ignore' };
  } else if (body.action === 'manual_buy_price') {
    if (
      typeof body.buyUnitPrice !== 'number' ||
      !Number.isSafeInteger(body.buyUnitPrice) ||
      body.buyUnitPrice < 0
    ) {
      return NextResponse.json(
        { error: 'buyUnitPrice must be a non-negative safe integer' },
        { status: 400 }
      );
    }
    action = { action: 'manual_buy_price', buyUnitPrice: body.buyUnitPrice };
  } else if (body.action === 'link_buy') {
    if (typeof body.buyTransactionId !== 'string' || !UUID_REGEX.test(body.buyTransactionId)) {
      return NextResponse.json({ error: 'Valid buyTransactionId UUID is required' }, { status: 400 });
    }
    action = { action: 'link_buy', buyTransactionId: body.buyTransactionId };
  } else {
    return NextResponse.json(
      { error: 'action must be manual_buy_price, link_buy, or ignore' },
      { status: 400 }
    );
  }

  // Primary path: atomic Postgres RPC (SELECT ... FOR UPDATE + advisory lock)
  if (typeof supabase.rpc === 'function') {
    const { data: rpcData, error: rpcErr } = await supabase.rpc('resolve_trade_match', {
      p_match_id: id,
      p_action: action.action,
      p_buy_unit_price: action.action === 'manual_buy_price' ? action.buyUnitPrice : null,
      p_buy_transaction_id: action.action === 'link_buy' ? action.buyTransactionId : null,
    });

    if (!rpcErr && rpcData && typeof rpcData === 'object') {
      const result = rpcData as {
        ok?: boolean;
        statusCode?: number;
        error?: string;
        resolvedId?: string;
        status?: string;
        remainderCreated?: boolean;
      };
      if (!result.ok) {
        const statusCode =
          result.statusCode === 400 || result.statusCode === 404 || result.statusCode === 409
            ? result.statusCode
            : 400;
        return NextResponse.json(
          { error: result.error ?? 'Could not resolve match' },
          { status: statusCode, headers: { 'Cache-Control': 'private, no-store' } }
        );
      }
      return NextResponse.json(
        {
          ok: true,
          resolvedId: result.resolvedId ?? id,
          status: result.status,
          remainderCreated: Boolean(result.remainderCreated),
        },
        { headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    if (rpcErr && !isMissingRpcError(rpcErr)) {
      console.error('resolve_trade_match RPC failed:', rpcErr.message);
      return NextResponse.json(
        { error: 'Failed to resolve match record' },
        { status: 500, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    if (rpcErr) {
      console.warn(
        'resolve_trade_match RPC not found (apply migration 0003_atomic_fifo_and_hardening.sql); falling back to optimistic-locked JS resolution.'
      );
    }
  }

  // Fallback path (only if migration 0003 is not yet applied) with optimistic locking on buy lot
  const { data: matchRow, error: fetchErr } = await supabase
    .from('trade_matches')
    .select(
      'id, account_name, item_id, item_name, sell_transaction_id, quantity, sell_gross_total, tax_total, sell_net_total, status, review_reason, closed_at'
    )
    .eq('id', id)
    .single();

  if (fetchErr || !matchRow) {
    return NextResponse.json({ error: 'Match record not found' }, { status: 404 });
  }

  if (matchRow.status !== 'needs_review') {
    return NextResponse.json(
      { error: `Match is already "${matchRow.status}"` },
      { status: 409 }
    );
  }

  const reviewMatch: ReviewableMatchRecord = {
    id: matchRow.id,
    accountName: matchRow.account_name,
    itemId: matchRow.item_id,
    itemName: matchRow.item_name,
    sellTransactionId: matchRow.sell_transaction_id,
    quantity: Number(matchRow.quantity),
    sellGrossTotal: Number(matchRow.sell_gross_total),
    taxTotal: Number(matchRow.tax_total),
    sellNetTotal: Number(matchRow.sell_net_total),
    status: matchRow.status,
    closedAt: matchRow.closed_at,
  };

  let openBuyLot: OpenBuyLotRecord | undefined;
  if (action.action === 'link_buy') {
    const { data: buyRow, error: buyErr } = await supabase
      .from('transactions')
      .select('id, account_name, item_id, item_name, side, quantity, remaining_qty, net_total, occurred_at')
      .eq('id', action.buyTransactionId)
      .single();

    if (buyErr || !buyRow || buyRow.side !== 'buy') {
      return NextResponse.json({ error: 'Open buy transaction not found' }, { status: 404 });
    }

    openBuyLot = {
      id: buyRow.id,
      accountName: buyRow.account_name,
      itemId: buyRow.item_id,
      itemName: buyRow.item_name,
      quantity: Number(buyRow.quantity),
      remainingQty: Number(buyRow.remaining_qty),
      netTotal: Number(buyRow.net_total),
      occurredAt: buyRow.occurred_at,
    };
  }

  let plan;
  try {
    plan = planMatchResolution(reviewMatch, action, openBuyLot);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Invalid match resolution';
    return NextResponse.json({ error: msg }, { status: 400 });
  }

  // Acquire buy-lot decrement FIRST with optimistic CAS lock (.eq('remaining_qty', ...))
  // so concurrent link_buy calls cannot double-allocate the same buy lot.
  if (action.action === 'link_buy' && plan.buyLotRemainingQty !== null && openBuyLot) {
    const { data: buyUpdRows, error: buyUpdErr } = await supabase
      .from('transactions')
      .update({ remaining_qty: plan.buyLotRemainingQty })
      .eq('id', action.buyTransactionId)
      .eq('remaining_qty', openBuyLot.remainingQty)
      .select('id');

    if (buyUpdErr) {
      console.error('buy lot remaining_qty update failed:', buyUpdErr.message);
      return NextResponse.json({ error: 'Failed to update buy lot remaining_qty' }, { status: 500 });
    }
    if (!buyUpdRows || buyUpdRows.length === 0) {
      return NextResponse.json(
        { error: 'Buy lot was modified concurrently; refresh and try again' },
        { status: 409 }
      );
    }
  }

  const restoreBuyLot = async () => {
    if (action.action === 'link_buy' && openBuyLot) {
      await supabase
        .from('transactions')
        .update({ remaining_qty: openBuyLot.remainingQty })
        .eq('id', action.buyTransactionId)
        .eq('remaining_qty', plan.buyLotRemainingQty);
    }
  };

  const { data: updatedRows, error: updateErr } = await supabase
    .from('trade_matches')
    .update(plan.targetUpdate)
    .eq('id', id)
    .eq('status', 'needs_review')
    .select('id');

  if (updateErr) {
    console.error('trade_matches resolve update failed:', updateErr.message);
    await restoreBuyLot();
    return NextResponse.json({ error: 'Failed to update match record' }, { status: 500 });
  }

  if (!updatedRows || updatedRows.length === 0) {
    await restoreBuyLot();
    return NextResponse.json(
      { error: 'Match was already resolved by another request' },
      { status: 409 }
    );
  }

  if (plan.remainderInsert) {
    const { error: remErr } = await supabase
      .from('trade_matches')
      .insert(plan.remainderInsert);
    if (remErr) {
      console.error('trade_matches remainder insert failed:', remErr.message);
      // Best-effort revert to needs_review + restore buy lot
      await supabase
        .from('trade_matches')
        .update({
          status: 'needs_review',
          buy_transaction_id: null,
          buy_cost_total: null,
          quantity: reviewMatch.quantity,
          sell_gross_total: reviewMatch.sellGrossTotal,
          tax_total: reviewMatch.taxTotal,
          sell_net_total: reviewMatch.sellNetTotal,
          opened_at: null,
          review_reason: matchRow.review_reason ?? 'unmatched_sell',
          resolved_at: null,
        })
        .eq('id', id);
      await restoreBuyLot();
      return NextResponse.json({ error: 'Failed to create remainder review item' }, { status: 500 });
    }
  }

  return NextResponse.json(
    {
      ok: true,
      resolvedId: id,
      status: plan.targetUpdate.status,
      remainderCreated: Boolean(plan.remainderInsert),
    },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
}
