-- order_timings: how the PAGE loaded for the customer who ordered, so the inline-script rollout can be judged on real phones.
--   page_variant   'i' = the script was inside the page, 'e' = it was a separate file
--   page_ready_ms  navigation start -> the order form was ready (the script had started)
--   page_dcl_ms    navigation start -> DOMContentLoaded finished
--   page_bytes     transfer size of the page document (0 = answered from the browser's cache)
--   repeat_visit   the browser had opened a product page before (a flag in its own storage; nothing identifies the person)
-- NULL = reported by an older storefront build.
ALTER TABLE order_timings ADD COLUMN IF NOT EXISTS page_variant text;
ALTER TABLE order_timings ADD COLUMN IF NOT EXISTS page_ready_ms integer;
ALTER TABLE order_timings ADD COLUMN IF NOT EXISTS page_dcl_ms integer;
ALTER TABLE order_timings ADD COLUMN IF NOT EXISTS page_bytes integer;
ALTER TABLE order_timings ADD COLUMN IF NOT EXISTS repeat_visit boolean;
