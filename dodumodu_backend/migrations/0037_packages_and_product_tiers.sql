-- Packages with a bundle quantity and price, and discount tiers that can belong to ONE product.
-- Additive: nothing already stored changes meaning (§8.7: past orders never change).
--
-- 1) orders.package_items: the packages a customer chose, frozen at order time as
--    [{ id, label, quantity, price, count }]. NULL for every order placed before packages
--    existed and for products without packages; those keep reading unit_price x quantity.
--    orders.quantity stays "total units", so COD limits, duplicate evidence and exports
--    keep working untouched.
ALTER TABLE orders ADD COLUMN package_items JSONB;

-- 2) discount_tiers.product_id: NULL = the global default set (exactly today's rows);
--    a value = that product's own set, which replaces the global one for that product.
--    The old table-wide UNIQUE(min_quantity) becomes one uniqueness rule per scope, so a
--    product can define "from 2 units" without colliding with the global "from 2 units".
ALTER TABLE discount_tiers ADD COLUMN product_id INTEGER REFERENCES products(id) ON DELETE CASCADE;
ALTER TABLE discount_tiers DROP CONSTRAINT discount_tiers_min_quantity_key;
CREATE UNIQUE INDEX discount_tiers_global_min_quantity ON discount_tiers (min_quantity) WHERE product_id IS NULL;
CREATE UNIQUE INDEX discount_tiers_product_min_quantity ON discount_tiers (product_id, min_quantity) WHERE product_id IS NOT NULL;
