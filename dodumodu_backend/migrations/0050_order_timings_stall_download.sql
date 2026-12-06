-- order_timings.stall_ms / download_ms: the two parts of a slow order the first version could not explain.
--   stall_ms     the browser's own wait before the request could start (queueing, a connection race)
--   download_ms  first byte -> last byte of the server's answer
-- NULL = reported by an older storefront build.
ALTER TABLE order_timings ADD COLUMN IF NOT EXISTS stall_ms integer;
ALTER TABLE order_timings ADD COLUMN IF NOT EXISTS download_ms integer;
