-- Package discounts allow two decimals of a percent (27.5%, 27.09%), which the whole-number discount_percent cannot hold.
-- discount_bps is the exact figure in basis points (100 = 1%). Additive and nullable: orders placed before this existed
-- keep their whole percent in discount_percent and read as discount_percent x 100 (§8.7: past orders never change).
ALTER TABLE orders ADD COLUMN discount_bps INTEGER;
