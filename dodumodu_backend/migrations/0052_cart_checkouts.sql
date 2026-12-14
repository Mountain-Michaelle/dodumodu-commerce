-- Cart checkout: ONE Paystack payment for a cart, with one ordinary order per product behind it.
-- The cart_checkouts row is the payment the customer makes (its reference is the one sent to Paystack); each order keeps its own row,
-- price, status history and payment attempt exactly as before, and points back here. Purely additive: orders without a cart are untouched.
CREATE TABLE IF NOT EXISTS cart_checkouts (
  id                       serial PRIMARY KEY,
  reference                text NOT NULL UNIQUE,
  idempotency_key          text NOT NULL UNIQUE,
  provider                 text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_-]{1,31}$'),
  amount_kobo              integer NOT NULL CHECK (amount_kobo > 0),
  currency                 text NOT NULL DEFAULT 'NGN',
  status                   text NOT NULL DEFAULT 'creating' CHECK (status IN ('creating', 'awaiting_payment', 'paid', 'failed')),
  checkout_url             text,
  provider_transaction_id  text,
  provider_domain          text,
  phone                    text NOT NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  paid_at                  timestamptz
);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cart_checkout_id integer REFERENCES cart_checkouts(id);
CREATE INDEX IF NOT EXISTS orders_cart_checkout_idx ON orders (cart_checkout_id) WHERE cart_checkout_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS cart_checkouts_open_idx ON cart_checkouts (created_at) WHERE status = 'awaiting_payment';
