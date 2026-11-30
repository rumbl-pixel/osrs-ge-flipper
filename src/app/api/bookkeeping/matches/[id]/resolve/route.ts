import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import {
  planMatchResolution,
  type OpenBuyLotRecord,
  type ResolveMatchAction,
  type ReviewableMatchRecord,
} from '@/lib/match-resolution';

export const runtime = 'nodejs';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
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

  const { data: matchRow, error: fetchErr } = await supabase
    .from('trade_matches')
    .select(
      'id, account_name, item_id, item_name, sell_transaction_id, quantity, sell_gross_total, tax_total, sell_net_total, status, closed_at'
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

  const { data: updatedRows, error: updateErr } = await supabase
    .from('trade_matches')
    .update(plan.targetUpdate)
    .eq('id', id)
    .eq('status', 'needs_review')
    .select('id');

  if (updateErr) {
    console.error('trade_matches resolve update failed:', updateErr.message);
    return NextResponse.json({ error: 'Failed to update match record' }, { status: 500 });
  }

  if (!updatedRows || updatedRows.length === 0) {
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
      return NextResponse.json({ error: 'Failed to create remainder review item' }, { status: 500 });
    }
  }

  if (action.action === 'link_buy' && plan.buyLotRemainingQty !== null) {
    const { error: buyUpdErr } = await supabase
      .from('transactions')
      .update({ remaining_qty: plan.buyLotRemainingQty })
      .eq('id', action.buyTransactionId);
    if (buyUpdErr) {
      console.error('buy lot remaining_qty update failed:', buyUpdErr.message);
      return NextResponse.json({ error: 'Failed to update buy lot remaining_qty' }, { status: 500 });
    }
  }

  return NextResponse.json({
    ok: true,
    resolvedId: id,
    status: plan.targetUpdate.status,
    remainderCreated: Boolean(plan.remainderInsert),
  });
}
