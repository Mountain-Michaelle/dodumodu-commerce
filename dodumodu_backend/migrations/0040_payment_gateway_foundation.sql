-- Additive payment lifecycle foundation. Existing order columns and OPay
-- callbacks remain intact so outstanding historical attempts stay verifiable.
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS customer_email TEXT;

CREATE TABLE IF NOT EXISTS payment_attempts (
  id BIGSERIAL PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  provider TEXT NOT NULL CHECK (provider IN ('paystack', 'opay', 'monnify', 'flutterwave')),
  reference TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  amount_kobo INTEGER NOT NULL CHECK (amount_kobo > 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status TEXT NOT NULL CHECK (status IN ('created', 'initializing', 'pending', 'unknown', 'succeeded', 'failed', 'cancelled', 'overpaid')),
  checkout_url TEXT,
  access_code TEXT,
  provider_reference TEXT,
  provider_transaction_id TEXT,
  provider_domain TEXT CHECK (provider_domain IS NULL OR provider_domain IN ('test', 'live')),
  initialization_lease_until TIMESTAMPTZ,
  last_verified_at TIMESTAMPTZ,
  failure_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  succeeded_at TIMESTAMPTZ
);

-- Only one attempt that can still collect money may be active for an order.
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_attempts_one_active_order
  ON payment_attempts(order_id)
  WHERE status IN ('created', 'initializing', 'pending', 'unknown');

CREATE INDEX IF NOT EXISTS idx_payment_attempts_reconcile
  ON payment_attempts(status, updated_at, id)
  WHERE status IN ('pending', 'unknown', 'initializing');

CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_attempts_provider_transaction
  ON payment_attempts(provider, provider_transaction_id)
  WHERE provider_transaction_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS payment_webhook_events (
  id BIGSERIAL PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('paystack', 'opay', 'monnify', 'flutterwave')),
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payment_reference TEXT,
  payload JSONB NOT NULL,
  signature_version TEXT NOT NULL,
  processing_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (processing_status IN ('pending', 'processing', 'processed', 'retry', 'dead_letter')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  last_error_code TEXT,
  UNIQUE(provider, event_id)
);

CREATE INDEX IF NOT EXISTS idx_payment_webhook_events_work
  ON payment_webhook_events(processing_status, next_attempt_at, id)
  WHERE processing_status IN ('pending', 'retry');

CREATE TABLE IF NOT EXISTS payment_audit_events (
  id BIGSERIAL PRIMARY KEY,
  order_id INTEGER REFERENCES orders(id) ON DELETE RESTRICT,
  payment_attempt_id BIGINT REFERENCES payment_attempts(id) ON DELETE RESTRICT,
  provider TEXT,
  event_type TEXT NOT NULL,
  outcome TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_audit_order_created
  ON payment_audit_events(order_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payment_outbox (
  id BIGSERIAL PRIMARY KEY,
  event_key TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'delivered', 'retry', 'dead_letter')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at TIMESTAMPTZ,
  last_error_code TEXT
);

CREATE INDEX IF NOT EXISTS idx_payment_outbox_work
  ON payment_outbox(status, next_attempt_at, id)
  WHERE status IN ('pending', 'retry');
