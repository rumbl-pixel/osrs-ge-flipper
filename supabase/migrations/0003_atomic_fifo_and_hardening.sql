-- Migration 0003: Atomic FIFO Recompute, Atomic Match Resolution, Indexes, Delete Safety & Snapshot Retention
-- Fixes P0-3 (FIFO & match-resolution race conditions) and P1-3 (missing indexes, FK/CHECK conflict, snapshot pruning).

-- 1. Performance & FK indexes
CREATE INDEX IF NOT EXISTS transactions_account_item_chron_idx
  ON public.transactions (account_name, item_id, occurred_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS trade_matches_account_item_status_idx
  ON public.trade_matches (account_name, item_id, status);

CREATE INDEX IF NOT EXISTS trade_matches_buy_tx_idx
  ON public.trade_matches (buy_transaction_id)
  WHERE buy_transaction_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS trade_matches_sell_tx_idx
  ON public.trade_matches (sell_transaction_id);

CREATE INDEX IF NOT EXISTS price_snapshots_captured_at_idx
  ON public.price_snapshots (captured_at DESC);

-- 2. Reconcile trade_matches.buy_transaction_id ON DELETE SET NULL with trade_matches_matched_requires_buy CHECK.
-- Deleting a buy transaction (or cascading from raw_events rollback) demotes matched rows to needs_review first.
CREATE OR REPLACE FUNCTION public.handle_buy_transaction_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.trade_matches
  SET
    status = 'needs_review',
    review_reason = 'buy_deleted',
    buy_transaction_id = NULL,
    buy_cost_total = NULL,
    opened_at = NULL,
    resolved_at = NULL
  WHERE buy_transaction_id = OLD.id
    AND status = 'matched';

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_transactions_before_delete_fix_matches ON public.transactions;
CREATE TRIGGER trg_transactions_before_delete_fix_matches
  BEFORE DELETE ON public.transactions
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_buy_transaction_delete();

-- 3. Exact proportional integer rounding matching bookkeeping-engine.ts scaleIntegerProportion()
CREATE OR REPLACE FUNCTION public.scale_integer_proportion(
  p_total BIGINT,
  p_num   BIGINT,
  p_den   BIGINT
)
RETURNS BIGINT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_prod NUMERIC;
  v_half NUMERIC;
BEGIN
  IF p_den <= 0 OR p_num <= 0 OR p_total = 0 THEN
    RETURN 0;
  END IF;
  IF p_num = p_den THEN
    RETURN p_total;
  END IF;

  v_prod := p_total::NUMERIC * p_num::NUMERIC;
  v_half := FLOOR(p_den::NUMERIC / 2);

  IF v_prod >= 0 THEN
    RETURN TRUNC((v_prod + v_half) / p_den::NUMERIC)::BIGINT;
  ELSE
    RETURN TRUNC((v_prod - v_half) / p_den::NUMERIC)::BIGINT;
  END IF;
END;
$$;

-- 4. Atomic FIFO recompute for one (account_name, item_id) bucket under pg_advisory_xact_lock
CREATE OR REPLACE FUNCTION public.recompute_fifo_bucket(
  p_account_name TEXT,
  p_item_id      INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account          TEXT := COALESCE(NULLIF(BTRIM(p_account_name), ''), 'main');
  v_tx               RECORD;
  v_locked_qty       BIGINT;
  v_init_rem         BIGINT;

  -- Open buy lot FIFO queue (parallel arrays to avoid temp-table catalog bloat)
  v_buy_ids          UUID[]        := ARRAY[]::UUID[];
  v_buy_rem_qty      BIGINT[]      := ARRAY[]::BIGINT[];
  v_buy_rem_cost     BIGINT[]      := ARRAY[]::BIGINT[];
  v_buy_opened_at    TIMESTAMPTZ[] := ARRAY[]::TIMESTAMPTZ[];
  v_buy_orig_rem     BIGINT[]      := ARRAY[]::BIGINT[];
  v_buy_len          INTEGER       := 0;
  v_cursor           INTEGER       := 1;

  -- Bulk remaining_qty updates
  v_upd_ids          UUID[]        := ARRAY[]::UUID[];
  v_upd_rem          BIGINT[]      := ARRAY[]::BIGINT[];

  -- Per-sell matching state
  v_sell_rem         BIGINT;
  v_sell_gross_rem   BIGINT;
  v_sell_tax_rem     BIGINT;
  v_match_qty        BIGINT;
  v_is_last_sell     BOOLEAN;
  v_is_last_buy      BOOLEAN;
  v_chunk_buy_cost   BIGINT;
  v_chunk_sell_gross BIGINT;
  v_chunk_tax        BIGINT;
  v_chunk_sell_net   BIGINT;
  v_sell_net_rem     BIGINT;
  v_init_buy_cost    BIGINT;

  -- Summary counters
  v_matches_created  INTEGER := 0;
  v_needs_review     INTEGER := 0;
  v_realized_profit  BIGINT  := 0;
  v_total_tax_paid   BIGINT  := 0;
  i                  INTEGER;
BEGIN
  IF p_item_id IS NULL OR p_item_id <= 0 THEN
    RAISE EXCEPTION 'p_item_id must be a positive integer';
  END IF;

  -- Serialize all FIFO mutations & match resolutions for this (account, item) bucket
  PERFORM pg_advisory_xact_lock(hashtext(v_account || ':' || p_item_id::TEXT));

  -- Clear recomputable matches; preserve manually confirmed & ignored matches
  DELETE FROM public.trade_matches
  WHERE account_name = v_account
    AND item_id = p_item_id
    AND status IN ('matched', 'needs_review');

  -- Iterate all transactions chronologically (buys before sells on identical timestamps)
  FOR v_tx IN
    SELECT
      t.id,
      t.raw_event_id,
      t.account_name,
      t.side,
      t.item_id,
      t.item_name,
      t.quantity,
      t.gross_total,
      t.tax_total,
      t.net_total,
      t.remaining_qty,
      t.occurred_at
    FROM public.transactions t
    WHERE t.account_name = v_account
      AND t.item_id = p_item_id
    ORDER BY
      t.occurred_at ASC,
      CASE WHEN t.side = 'buy' THEN 0 ELSE 1 END ASC,
      t.raw_event_id ASC,
      t.id ASC
  LOOP
    SELECT COALESCE(SUM(m.quantity), 0)::BIGINT
    INTO v_locked_qty
    FROM public.trade_matches m
    WHERE m.account_name = v_account
      AND m.item_id = p_item_id
      AND m.status IN ('confirmed', 'ignored')
      AND (m.buy_transaction_id = v_tx.id OR m.sell_transaction_id = v_tx.id);

    v_init_rem := GREATEST(0, v_tx.quantity - v_locked_qty);

    IF v_tx.side = 'buy' THEN
      IF v_init_rem > 0 AND v_tx.quantity > 0 THEN
        IF v_init_rem = v_tx.quantity THEN
          v_init_buy_cost := v_tx.net_total;
        ELSE
          v_init_buy_cost := public.scale_integer_proportion(v_tx.net_total, v_init_rem, v_tx.quantity);
        END IF;

        v_buy_len       := v_buy_len + 1;
        v_buy_ids       := array_append(v_buy_ids, v_tx.id);
        v_buy_rem_qty   := array_append(v_buy_rem_qty, v_init_rem);
        v_buy_rem_cost  := array_append(v_buy_rem_cost, v_init_buy_cost);
        v_buy_opened_at := array_append(v_buy_opened_at, v_tx.occurred_at);
        v_buy_orig_rem  := array_append(v_buy_orig_rem, v_tx.remaining_qty);
      ELSE
        IF v_tx.remaining_qty <> 0 THEN
          v_upd_ids := array_append(v_upd_ids, v_tx.id);
          v_upd_rem := array_append(v_upd_rem, 0::BIGINT);
        END IF;
      END IF;
    ELSE
      -- side = 'sell'
      IF v_init_rem > 0 AND v_tx.quantity > 0 THEN
        v_sell_rem := v_init_rem;
        IF v_sell_rem = v_tx.quantity THEN
          v_sell_gross_rem := v_tx.gross_total;
          v_sell_tax_rem   := v_tx.tax_total;
        ELSE
          v_sell_gross_rem := public.scale_integer_proportion(v_tx.gross_total, v_sell_rem, v_tx.quantity);
          v_sell_tax_rem   := public.scale_integer_proportion(v_tx.tax_total, v_sell_rem, v_tx.quantity);
        END IF;

        WHILE v_sell_rem > 0 AND v_cursor <= v_buy_len LOOP
          IF v_buy_rem_qty[v_cursor] <= 0 THEN
            v_cursor := v_cursor + 1;
            CONTINUE;
          END IF;

          v_match_qty    := LEAST(v_sell_rem, v_buy_rem_qty[v_cursor]);
          v_is_last_sell := (v_match_qty = v_sell_rem);
          v_is_last_buy  := (v_match_qty = v_buy_rem_qty[v_cursor]);

          IF v_is_last_buy THEN
            v_chunk_buy_cost := v_buy_rem_cost[v_cursor];
          ELSE
            v_chunk_buy_cost := public.scale_integer_proportion(
              v_buy_rem_cost[v_cursor],
              v_match_qty,
              v_buy_rem_qty[v_cursor]
            );
          END IF;

          IF v_is_last_sell THEN
            v_chunk_sell_gross := v_sell_gross_rem;
            v_chunk_tax        := v_sell_tax_rem;
          ELSE
            v_chunk_sell_gross := public.scale_integer_proportion(v_sell_gross_rem, v_match_qty, v_sell_rem);
            v_chunk_tax        := public.scale_integer_proportion(v_sell_tax_rem, v_match_qty, v_sell_rem);
          END IF;

          v_chunk_sell_net := v_chunk_sell_gross - v_chunk_tax;

          INSERT INTO public.trade_matches (
            account_name,
            item_id,
            item_name,
            buy_transaction_id,
            sell_transaction_id,
            quantity,
            buy_cost_total,
            sell_gross_total,
            tax_total,
            sell_net_total,
            status,
            review_reason,
            opened_at,
            closed_at
          ) VALUES (
            v_tx.account_name,
            v_tx.item_id,
            v_tx.item_name,
            v_buy_ids[v_cursor],
            v_tx.id,
            v_match_qty,
            v_chunk_buy_cost,
            v_chunk_sell_gross,
            v_chunk_tax,
            v_chunk_sell_net,
            'matched',
            NULL,
            v_buy_opened_at[v_cursor],
            v_tx.occurred_at
          );

          v_matches_created := v_matches_created + 1;
          v_realized_profit := v_realized_profit + (v_chunk_sell_net - v_chunk_buy_cost);
          v_total_tax_paid  := v_total_tax_paid + v_chunk_tax;

          v_buy_rem_qty[v_cursor]  := v_buy_rem_qty[v_cursor] - v_match_qty;
          v_buy_rem_cost[v_cursor] := v_buy_rem_cost[v_cursor] - v_chunk_buy_cost;
          IF v_buy_rem_qty[v_cursor] = 0 THEN
            v_cursor := v_cursor + 1;
          END IF;

          v_sell_rem       := v_sell_rem - v_match_qty;
          v_sell_gross_rem := v_sell_gross_rem - v_chunk_sell_gross;
          v_sell_tax_rem   := v_sell_tax_rem - v_chunk_tax;
        END LOOP;

        IF v_sell_rem > 0 THEN
          v_sell_net_rem := v_sell_gross_rem - v_sell_tax_rem;
          INSERT INTO public.trade_matches (
            account_name,
            item_id,
            item_name,
            buy_transaction_id,
            sell_transaction_id,
            quantity,
            buy_cost_total,
            sell_gross_total,
            tax_total,
            sell_net_total,
            status,
            review_reason,
            opened_at,
            closed_at
          ) VALUES (
            v_tx.account_name,
            v_tx.item_id,
            v_tx.item_name,
            NULL,
            v_tx.id,
            v_sell_rem,
            NULL,
            v_sell_gross_rem,
            v_sell_tax_rem,
            v_sell_net_rem,
            'needs_review',
            'unmatched_sell',
            NULL,
            v_tx.occurred_at
          );

          v_needs_review   := v_needs_review + 1;
          v_total_tax_paid := v_total_tax_paid + v_sell_tax_rem;
        END IF;
      END IF;

      -- Sell transactions always finish with remaining_qty = 0
      IF v_tx.remaining_qty <> 0 THEN
        v_upd_ids := array_append(v_upd_ids, v_tx.id);
        v_upd_rem := array_append(v_upd_rem, 0::BIGINT);
      END IF;
    END IF;
  END LOOP;

  -- Queue changed buy lot remaining_qty updates
  IF v_buy_len > 0 THEN
    FOR i IN 1..v_buy_len LOOP
      IF v_buy_rem_qty[i] <> v_buy_orig_rem[i] THEN
        v_upd_ids := array_append(v_upd_ids, v_buy_ids[i]);
        v_upd_rem := array_append(v_upd_rem, v_buy_rem_qty[i]);
      END IF;
    END LOOP;
  END IF;

  -- Single bulk UPDATE (eliminates N+1 single-row updates)
  IF array_length(v_upd_ids, 1) IS NOT NULL THEN
    UPDATE public.transactions AS t
    SET remaining_qty = u.new_rem
    FROM UNNEST(v_upd_ids, v_upd_rem) AS u(tx_id, new_rem)
    WHERE t.id = u.tx_id;
  END IF;

  RETURN jsonb_build_object(
    'matchesCreated', v_matches_created,
    'needsReviewCount', v_needs_review,
    'realizedProfit', v_realized_profit,
    'totalTaxPaid', v_total_tax_paid
  );
END;
$$;

-- 5. Atomic match resolution RPC (SELECT ... FOR UPDATE + advisory lock)
CREATE OR REPLACE FUNCTION public.resolve_trade_match(
  p_match_id           UUID,
  p_action             TEXT,
  p_buy_unit_price     BIGINT DEFAULT NULL,
  p_buy_transaction_id UUID DEFAULT NULL,
  p_now                TIMESTAMPTZ DEFAULT now()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_match           public.trade_matches%ROWTYPE;
  v_buy             public.transactions%ROWTYPE;
  v_buy_cost_num    NUMERIC;
  v_buy_cost        BIGINT;
  v_matched_qty     BIGINT;
  v_new_buy_rem     BIGINT;
  v_conf_gross      BIGINT;
  v_conf_tax        BIGINT;
  v_conf_net        BIGINT;
  v_rem_qty         BIGINT;
  v_rem_gross       BIGINT;
  v_rem_tax         BIGINT;
  v_rem_net         BIGINT;
  v_remainder_made  BOOLEAN := FALSE;
  v_final_status    TEXT;
BEGIN
  SELECT * INTO v_match
  FROM public.trade_matches
  WHERE id = p_match_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 404, 'error', 'Match record not found');
  END IF;

  IF v_match.status <> 'needs_review' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 409,
      'error', format('Match is already "%s"', v_match.status)
    );
  END IF;

  -- Serialize with any concurrent recompute_fifo_bucket for the same (account, item)
  PERFORM pg_advisory_xact_lock(hashtext(v_match.account_name || ':' || v_match.item_id::TEXT));

  IF p_action = 'ignore' THEN
    UPDATE public.trade_matches
    SET
      status = 'ignored',
      buy_transaction_id = NULL,
      buy_cost_total = NULL,
      review_reason = 'not_a_flip',
      resolved_at = p_now
    WHERE id = p_match_id;

    v_final_status := 'ignored';

  ELSIF p_action = 'manual_buy_price' THEN
    IF p_buy_unit_price IS NULL OR p_buy_unit_price < 0 THEN
      RETURN jsonb_build_object(
        'ok', false,
        'statusCode', 400,
        'error', 'buyUnitPrice must be a non-negative integer'
      );
    END IF;

    v_buy_cost_num := p_buy_unit_price::NUMERIC * v_match.quantity::NUMERIC;
    IF v_buy_cost_num > 9007199254740991::NUMERIC THEN
      RETURN jsonb_build_object(
        'ok', false,
        'statusCode', 400,
        'error', 'buyCostTotal exceeds JS safe integer range'
      );
    END IF;
    v_buy_cost := v_buy_cost_num::BIGINT;

    UPDATE public.trade_matches
    SET
      status = 'confirmed',
      buy_cost_total = v_buy_cost,
      review_reason = 'manual_buy_price',
      resolved_at = p_now
    WHERE id = p_match_id;

    v_final_status := 'confirmed';

  ELSIF p_action = 'link_buy' THEN
    IF p_buy_transaction_id IS NULL THEN
      RETURN jsonb_build_object(
        'ok', false,
        'statusCode', 400,
        'error', 'Valid buyTransactionId UUID is required'
      );
    END IF;

    SELECT * INTO v_buy
    FROM public.transactions
    WHERE id = p_buy_transaction_id
    FOR UPDATE;

    IF NOT FOUND OR v_buy.side <> 'buy' THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 404, 'error', 'Open buy transaction not found');
    END IF;

    IF v_buy.account_name <> v_match.account_name THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'error', 'Buy lot belongs to a different account');
    END IF;

    IF v_buy.item_id <> v_match.item_id THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'error', 'Buy lot belongs to a different item');
    END IF;

    IF v_buy.remaining_qty <= 0 OR v_buy.remaining_qty > v_buy.quantity THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 409, 'error', 'Buy lot has no remaining quantity available');
    END IF;

    v_matched_qty := LEAST(v_match.quantity, v_buy.remaining_qty);
    IF v_matched_qty = v_buy.quantity THEN
      v_buy_cost := v_buy.net_total;
    ELSE
      v_buy_cost := public.scale_integer_proportion(v_buy.net_total, v_matched_qty, v_buy.quantity);
    END IF;

    v_new_buy_rem := v_buy.remaining_qty - v_matched_qty;

    IF v_matched_qty = v_match.quantity THEN
      UPDATE public.trade_matches
      SET
        status = 'confirmed',
        buy_transaction_id = v_buy.id,
        buy_cost_total = v_buy_cost,
        opened_at = v_buy.occurred_at,
        review_reason = 'manual_link_buy',
        resolved_at = p_now
      WHERE id = p_match_id;
    ELSE
      v_conf_gross := public.scale_integer_proportion(v_match.sell_gross_total, v_matched_qty, v_match.quantity);
      v_conf_tax   := public.scale_integer_proportion(v_match.tax_total, v_matched_qty, v_match.quantity);
      v_conf_net   := v_conf_gross - v_conf_tax;

      v_rem_qty   := v_match.quantity - v_matched_qty;
      v_rem_gross := v_match.sell_gross_total - v_conf_gross;
      v_rem_tax   := v_match.tax_total - v_conf_tax;
      v_rem_net   := v_rem_gross - v_rem_tax;

      UPDATE public.trade_matches
      SET
        status = 'confirmed',
        buy_transaction_id = v_buy.id,
        quantity = v_matched_qty,
        buy_cost_total = v_buy_cost,
        sell_gross_total = v_conf_gross,
        tax_total = v_conf_tax,
        sell_net_total = v_conf_net,
        opened_at = v_buy.occurred_at,
        review_reason = 'manual_link_buy',
        resolved_at = p_now
      WHERE id = p_match_id;

      INSERT INTO public.trade_matches (
        account_name,
        item_id,
        item_name,
        buy_transaction_id,
        sell_transaction_id,
        quantity,
        buy_cost_total,
        sell_gross_total,
        tax_total,
        sell_net_total,
        status,
        review_reason,
        opened_at,
        closed_at
      ) VALUES (
        v_match.account_name,
        v_match.item_id,
        v_match.item_name,
        NULL,
        v_match.sell_transaction_id,
        v_rem_qty,
        NULL,
        v_rem_gross,
        v_rem_tax,
        v_rem_net,
        'needs_review',
        'unmatched_sell',
        NULL,
        v_match.closed_at
      );

      v_remainder_made := TRUE;
    END IF;

    UPDATE public.transactions
    SET remaining_qty = v_new_buy_rem
    WHERE id = v_buy.id;

    v_final_status := 'confirmed';

  ELSE
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 400,
      'error', 'action must be manual_buy_price, link_buy, or ignore'
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'resolvedId', p_match_id,
    'status', v_final_status,
    'remainderCreated', v_remainder_made
  );
END;
$$;

-- 6. Snapshot retention pruning function (keeps Supabase free-tier usage bounded)
CREATE OR REPLACE FUNCTION public.prune_old_price_snapshots(
  p_keep_days INTEGER DEFAULT 30
)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted BIGINT;
BEGIN
  DELETE FROM public.price_snapshots
  WHERE captured_at < now() - make_interval(days => GREATEST(1, COALESCE(p_keep_days, 30)));

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

-- Restrict RPC execution strictly to service_role
REVOKE ALL ON FUNCTION public.handle_buy_transaction_delete() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.scale_integer_proportion(BIGINT, BIGINT, BIGINT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.recompute_fifo_bucket(TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resolve_trade_match(UUID, TEXT, BIGINT, UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prune_old_price_snapshots(INTEGER) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.recompute_fifo_bucket(TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.resolve_trade_match(UUID, TEXT, BIGINT, UUID, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.prune_old_price_snapshots(INTEGER) TO service_role;
