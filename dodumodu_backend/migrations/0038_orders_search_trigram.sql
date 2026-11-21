-- The admin orders search matches a term anywhere in the reference, the phone number or the customer
-- name (LIKE '%term%'). No btree can serve a leading wildcard, so every search read the whole orders
-- table: 300-770 ms on 250,000 orders, growing linearly. A trigram GIN index can serve it, for terms of
-- three or more characters (shorter terms still scan, exactly as before). One index per searched field
-- lets Postgres answer the OR with a bitmap union instead of a scan.
--
-- The search behaves exactly as it did: substring on all three fields. Only how it is answered changes.
--
-- pg_trgm is a contrib extension shipped with PostgreSQL and available on Neon. CREATE EXTENSION needs
-- the migration role to be allowed to create it; if it is not, this migration fails loudly and the search
-- keeps working (it just keeps scanning), so nothing is half-applied.
--
-- Idempotent: IF NOT EXISTS on every statement.

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS idx_orders_customer_name_trgm ON orders USING gin (lower(customer_name) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_orders_reference_trgm ON orders USING gin (lower(reference) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_orders_phone_trgm ON orders USING gin (phone gin_trgm_ops);
