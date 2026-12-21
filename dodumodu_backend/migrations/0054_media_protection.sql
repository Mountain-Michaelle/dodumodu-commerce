-- Per-image protection. A protected image's twin (key.wm.webp) is the watermarked copy; an open image's twin is a plain copy of the image,
-- so the one Cloudflare rule can send every direct open to the twin and never hit a missing file. Purely additive: the default is false.
ALTER TABLE media ADD COLUMN IF NOT EXISTS is_protected boolean NOT NULL DEFAULT false;
