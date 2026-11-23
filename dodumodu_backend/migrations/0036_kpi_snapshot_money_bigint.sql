-- monthly_kpi_snapshots stores money in kobo. delivered_revenue and collected_amount were 32-bit
-- integers, which top out at 2,147,483,647 kobo (about N21.5 million). A month of delivered orders passes
-- that for any shop doing real volume, and then writing the month's snapshot failed with
-- "value ... is out of range for type integer", so the monthly KPI report returned a 500 for every
-- window that included a closed month.
--
-- Widening int -> bigint is lossless. The table holds one row per closed month, so the rewrite is instant.
-- The Drizzle columns use bigint({ mode: "number" }), which reads back as a JS number (safe to 2^53, about
-- N90 trillion), so nothing that reads these fields changes.
--
-- Idempotent: setting a column that is already bigint to bigint is a no-op.

ALTER TABLE monthly_kpi_snapshots
  ALTER COLUMN delivered_revenue TYPE bigint,
  ALTER COLUMN collected_amount TYPE bigint;
