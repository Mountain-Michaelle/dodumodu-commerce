-- Atomic payment result application for Neon HTTP. The attempt state, legacy
-- order status projection, history and notification outbox commit together.
CREATE OR REPLACE FUNCTION apply_payment_result(
  p_attempt_id INTEGER,
  p_order_id INTEGER,
  p_provider TEXT,
  p_reference TEXT,
  p_amount_kobo INTEGER,
  p_currency TEXT,
  p_target TEXT,
  p_transaction_id TEXT,
  p_provider_domain TEXT,
  p_source TEXT
) RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
  v_attempt payment_attempts%ROWTYPE;
  v_order_status TEXT;
  v_attempt_status TEXT;
  v_duplicate_success BOOLEAN := FALSE;
BEGIN
  IF p_target NOT IN ('paid', 'failed') THEN
    RAISE EXCEPTION 'invalid payment target';
  END IF;

  IF p_attempt_id IS NOT NULL THEN
    SELECT * INTO v_attempt
      FROM payment_attempts
      WHERE id = p_attempt_id AND order_id = p_order_id
      FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'payment attempt not found';
    END IF;
    IF v_attempt.provider <> p_provider
      OR v_attempt.reference <> p_reference
      OR v_attempt.amount_kobo <> p_amount_kobo
      OR v_attempt.currency <> p_currency THEN
      RAISE EXCEPTION 'payment attempt snapshot mismatch';
    END IF;
    v_attempt_status := v_attempt.status;
  ELSIF p_provider <> 'opay' THEN
    RAISE EXCEPTION 'attempt required for non-legacy provider';
  END IF;

  SELECT status INTO v_order_status
    FROM orders
    WHERE id = p_order_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'order not found';
  END IF;

  IF p_attempt_id IS NULL AND p_target = 'paid' AND v_order_status NOT IN ('awaiting_payment', 'failed') THEN
    v_duplicate_success := TRUE;
  END IF;

  IF p_attempt_id IS NOT NULL THEN
    IF p_target = 'paid' THEN
      IF v_order_status NOT IN ('awaiting_payment', 'failed') AND v_attempt_status NOT IN ('succeeded', 'overpaid') THEN
        v_attempt_status := 'overpaid';
        v_duplicate_success := TRUE;
      ELSE
        v_attempt_status := 'succeeded';
      END IF;
    ELSIF v_attempt_status <> 'succeeded' THEN
      v_attempt_status := 'failed';
    END IF;

    BEGIN
      UPDATE payment_attempts
        SET status = v_attempt_status,
            provider_transaction_id = CASE
              WHEN v_attempt_status = 'overpaid' OR (p_target = 'failed' AND v_attempt.status = 'succeeded')
                THEN provider_transaction_id
              ELSE COALESCE(p_transaction_id, provider_transaction_id)
            END,
            provider_domain = COALESCE(p_provider_domain, provider_domain),
            last_verified_at = now(),
            succeeded_at = CASE WHEN v_attempt_status IN ('succeeded', 'overpaid') THEN COALESCE(succeeded_at, now()) ELSE succeeded_at END,
            initialization_lease_until = NULL,
            updated_at = now()
        WHERE id = p_attempt_id;
    EXCEPTION WHEN unique_violation THEN
      v_attempt_status := 'overpaid';
      v_duplicate_success := TRUE;
      UPDATE payment_attempts
        SET status = 'overpaid',
            provider_domain = COALESCE(p_provider_domain, provider_domain),
            last_verified_at = now(),
            succeeded_at = COALESCE(succeeded_at, now()),
            initialization_lease_until = NULL,
            updated_at = now()
        WHERE id = p_attempt_id;
    END;
  END IF;

  IF p_target = 'paid' AND v_order_status IN ('awaiting_payment', 'failed') THEN
    UPDATE orders SET status = 'paid', updated_at = now() WHERE id = p_order_id;
    INSERT INTO order_status_history(order_id, old_status, new_status, changed_by, reason)
      VALUES (p_order_id, v_order_status, 'paid', p_source, 'Provider-verified payment success');
    v_order_status := 'paid';
  ELSIF p_target = 'failed' AND v_order_status = 'awaiting_payment'
    AND (p_attempt_id IS NULL OR v_attempt.status <> 'succeeded') THEN
    UPDATE orders SET status = 'failed', updated_at = now() WHERE id = p_order_id;
    INSERT INTO order_status_history(order_id, old_status, new_status, changed_by, reason)
      VALUES (p_order_id, v_order_status, 'failed', p_source, 'Provider-verified payment failure');
    v_order_status := 'failed';
  END IF;

  IF p_target = 'paid' AND v_order_status IN ('paid', 'delivered') THEN
    UPDATE payment_attempts
      SET status = 'cancelled', initialization_lease_until = NULL, updated_at = now()
      WHERE order_id = p_order_id
        AND id IS DISTINCT FROM p_attempt_id
        AND status IN ('created', 'initializing', 'pending', 'unknown');
  END IF;

  IF v_duplicate_success THEN
    INSERT INTO payment_audit_events(order_id, payment_attempt_id, provider, event_type, outcome, detail)
      VALUES (p_order_id, p_attempt_id, p_provider, 'late_or_duplicate_payment_success', 'manual_review',
        jsonb_build_object('reference', p_reference, 'transactionId', p_transaction_id, 'orderStatus', v_order_status));
  END IF;

  IF (p_target = 'paid' AND v_order_status IN ('paid', 'delivered'))
    OR (p_target = 'failed' AND v_order_status = 'failed'
      AND (p_attempt_id IS NULL OR v_attempt_status <> 'succeeded')) THEN
    INSERT INTO payment_outbox(event_key, event_type, payload)
      SELECT
        'payment:' || id::text || ':' || p_target,
        CASE WHEN p_target = 'paid' THEN 'payment_succeeded' ELSE 'payment_failed' END,
        jsonb_build_object('orderId', id, 'reference', reference, 'amount', amount, 'currency', currency)
      FROM orders WHERE id = p_order_id
      ON CONFLICT (event_key) DO NOTHING;
  END IF;
END;
$$;
