-- Synthetic schema for the hosting benchmark. Same shape as the storefront's hot path, none of its real data.
CREATE TABLE IF NOT EXISTS bench_products (id serial PRIMARY KEY, slug text UNIQUE NOT NULL, name text NOT NULL, price integer NOT NULL, body jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS bench_orders (id bigserial PRIMARY KEY, idem text UNIQUE NOT NULL, product_id integer NOT NULL REFERENCES bench_products(id), qty integer NOT NULL, phone text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
INSERT INTO bench_products (slug, name, price, body)
SELECT 'p-' || g, 'Synthetic product ' || g, 1500000 + g, jsonb_build_object('benefits', jsonb_build_array('a','b','c'), 'faq', jsonb_build_array(jsonb_build_object('q','q','a','a')))
FROM generate_series(1, 200) g ON CONFLICT DO NOTHING;
