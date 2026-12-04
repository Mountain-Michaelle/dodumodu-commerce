-- Section visibility/order and customer-facing CTA, checkout-label, navigation,
-- and footer copy. A partial object preserves the legacy storefront through the
-- shared defaults in dodumodu_site/shared/scripts/storefrontSections.js.
-- 0046 follows the newest main-branch migration (0045_optional_whatsapp); 0037 and 0040
-- already have duplicate historical numbers and are intentionally not reused.
ALTER TABLE product_pages
  ADD COLUMN IF NOT EXISTS storefront jsonb NOT NULL DEFAULT '{}'::jsonb;
