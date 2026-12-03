-- The WhatsApp number is optional on the order form. NULL means the customer did not give one; the phone number is never copied into it.
-- Dropping NOT NULL rewrites nothing and keeps every stored value, so it is safe on a live table and on an already-migrated one.
ALTER TABLE orders ALTER COLUMN whatsapp DROP NOT NULL;
