-- Serialize initial/retry attempt reservation with provider-confirmed payment
-- results by locking the order row. This closes the race between a late success
-- webhook and a customer retry request.
CREATE OR REPLACE FUNCTION reserve_payment_attempt(
  p_order_id INTEGER,
  p_provider TEXT,
  p_reference TEXT,
  p_idempotency_key TEXT,
  p_amount_kobo INTEGER,
  p_currency TEXT,
  p_retry BOOLEAN
) RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
  v_order orders%ROWTYPE;
  v_latest payment_attempts%ROWTYPE;
  v_created payment_attempts%ROWTYPE;
  v_active payment_attempts%ROWTYPE;
BEGIN
  SELECT * INTO v_order FROM orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'order not found for payment attempt reservation';
  END IF;
  IF v_order.payment_method <> 'pay_now'
    OR v_order.amount <> p_amount_kobo
    OR v_order.currency <> p_currency THEN
    RAISE EXCEPTION 'order payment snapshot mismatch';
  END IF;

  IF p_retry THEN
    IF v_order.status NOT IN ('failed', 'awaiting_payment') THEN
      RAISE EXCEPTION 'order is not eligible for payment retry';
    END IF;
  ELSIF v_order.status <> 'awaiting_payment' THEN
    RAISE EXCEPTION 'order is not awaiting initial payment';
  END IF;

  SELECT * INTO v_latest
    FROM payment_attempts
    WHERE order_id = p_order_id
    ORDER BY id DESC
    LIMIT 1
    FOR UPDATE;

  IF FOUND THEN
    IF v_latest.status IN ('created', 'initializing', 'pending', 'unknown') THEN
      RETURN;
    END IF;
    IF NOT p_retry THEN
      RAISE EXCEPTION 'payment attempt already exists; explicit retry is required';
    END IF;
    IF v_latest.status NOT IN ('failed', 'cancelled') THEN
      RAISE EXCEPTION 'latest payment attempt is not retryable';
    END IF;
  ELSIF p_retry THEN
    RAISE EXCEPTION 'no previous payment attempt exists to retry';
  END IF;

  IF p_retry AND v_order.status = 'failed' THEN
    UPDATE orders SET status = 'awaiting_payment', updated_at = now()
      WHERE id = p_order_id AND status = 'failed';
    INSERT INTO order_status_history(order_id, old_status, new_status, changed_by, reason)
      VALUES (p_order_id, 'failed', 'awaiting_payment', 'payment_retry', 'Customer requested a new payment attempt');
  END IF;

  INSERT INTO payment_attempts(
    order_id, provider, reference, idempotency_key, amount_kobo, currency,
    status
  ) VALUES (
    p_order_id, p_provider, p_reference, p_idempotency_key, p_amount_kobo, p_currency,
    'created'
  ) ON CONFLICT DO NOTHING
  RETURNING * INTO v_created;

  IF NOT FOUND THEN
    SELECT * INTO v_active
      FROM payment_attempts
      WHERE order_id = p_order_id
        AND status IN ('created', 'initializing', 'pending', 'unknown')
      ORDER BY id DESC
      LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'payment attempt reservation conflict';
    END IF;
  END IF;
END;
$$;


-- Provider, reference, idempotency key, amount and currency are the immutable
-- payment-attempt snapshot. Only lifecycle/verification fields may be updated.
CREATE OR REPLACE FUNCTION prevent_payment_attempt_snapshot_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.order_id IS DISTINCT FROM OLD.order_id
    OR NEW.provider IS DISTINCT FROM OLD.provider
    OR NEW.reference IS DISTINCT FROM OLD.reference
    OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
    OR NEW.amount_kobo IS DISTINCT FROM OLD.amount_kobo
    OR NEW.currency IS DISTINCT FROM OLD.currency THEN
    RAISE EXCEPTION 'payment attempt snapshot is immutable'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS payment_attempt_snapshot_immutable ON payment_attempts;
CREATE TRIGGER payment_attempt_snapshot_immutable
  BEFORE UPDATE ON payment_attempts
  FOR EACH ROW
  EXECUTE FUNCTION prevent_payment_attempt_snapshot_mutation();
