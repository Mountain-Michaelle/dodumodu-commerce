-- order_timings.warm: whether the connection warm-up (one tiny GET /health once the form was complete) was sent before the order.
-- Lets the real orders say whether warming the connection is worth keeping. NULL = reported by an older storefront build.
ALTER TABLE order_timings ADD COLUMN IF NOT EXISTS warm boolean;
