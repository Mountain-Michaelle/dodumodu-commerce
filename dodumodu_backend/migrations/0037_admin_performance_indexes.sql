-- Admin list/detail performance: the indexes the admin queries were missing, and the ones that only
-- cost writes. Each change was measured on a 250,000-order table before it was made.
--
-- ADDED
--   order_status_history (order_id, id DESC)
--       The order detail modal reads one order's history ordered by id. With no index on order_id it
--       was a parallel seq scan of the whole history table to return two rows.
--   orders (product_id, created_at DESC) WHERE deleted_at IS NULL
--       The product filter on the orders list; product_id is a foreign key that had no index, so
--       filtering by product scanned every order. Matches the list's "not deleted, newest first".
--   orders (lower(reference) text_pattern_ops)
--       findByReference (the payment webhook path) compares lower(reference), which the plain unique
--       index on reference cannot serve, so a miss scanned the table. text_pattern_ops also lets the
--       admin reference search use an index prefix match under any database collation.
--   orders (phone text_pattern_ops)
--       Replaces idx_orders_phone for the same reason: phone search is a prefix match, and a prefix
--       LIKE needs text_pattern_ops unless the database collation is C. It also serves phone = $1.
--
-- DROPPED (each is a leading-column duplicate of another index with the identical predicate, so it
-- answers no query that the other does not, and every order insert still pays to maintain it)
--   idx_orders_phone            -> idx_orders_phone_address_product, and the new prefix index above
--   idx_orders_phone_norm       -> idx_orders_phone_norm_created
--   idx_orders_created_from_ip  -> idx_orders_ip_created
--   idx_orders_assigned_to      -> idx_orders_scope
--   idx_spam_flags_active_phone -> idx_spam_flags_one_active (same columns and predicate, and unique)
--   idx_site_builds_build_id    -> site_builds_build_id_key (unique constraint)
--
-- Idempotent: IF NOT EXISTS / IF EXISTS throughout.

CREATE INDEX IF NOT EXISTS idx_order_status_history_order ON order_status_history (order_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_orders_product_created ON orders (product_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_orders_reference_lower ON orders (lower(reference) text_pattern_ops);
CREATE INDEX IF NOT EXISTS idx_orders_phone_prefix ON orders (phone text_pattern_ops);

DROP INDEX IF EXISTS idx_orders_phone;
DROP INDEX IF EXISTS idx_orders_phone_norm;
DROP INDEX IF EXISTS idx_orders_created_from_ip;
DROP INDEX IF EXISTS idx_orders_assigned_to;
DROP INDEX IF EXISTS idx_spam_flags_active_phone;
DROP INDEX IF EXISTS idx_site_builds_build_id;
