-- Recovery leases prevent overlapping cron invocations from processing the same
-- durable payment inbox/outbox record. Expired leases are eligible for retry.
ALTER TABLE payment_webhook_events
  ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;

ALTER TABLE payment_outbox
  ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_payment_webhook_events_lease
  ON payment_webhook_events(lease_until, next_attempt_at, id)
  WHERE processing_status IN ('pending', 'retry', 'processing');

CREATE INDEX IF NOT EXISTS idx_payment_outbox_lease
  ON payment_outbox(lease_until, next_attempt_at, id)
  WHERE status IN ('pending', 'retry', 'processing');
