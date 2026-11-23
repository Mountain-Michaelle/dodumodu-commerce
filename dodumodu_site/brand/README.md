# DODUMODU brand files

Ready to upload. Every file is centred, optimised, and under 50 KB. Source of truth: `source/*.svg`.

| Need | File |
|---|---|
| **WhatsApp / Facebook / Instagram profile** (circle-safe, white) | `icon/dodumodu-icon-640.png` (or `.jpg`); `icon/dodumodu-icon-1024.png` for the highest quality |
| Small avatars, favicon source, app lists | `icon/dodumodu-icon-192.png`, `icon/dodumodu-icon-96.png` |
| Icon on any background (transparent) | `icon/dodumodu-icon-512-transparent.png` |
| Full name on a square (marketplaces, catalogue, cover) | `icon/dodumodu-wordmark-square-1024.png` / `-640` (`.jpg` too) |
| **Checkout / website brand logo** (transparent) | `logo/dodumodu-logo-600w.png` (shown at 300 px wide, sharp on phones); `logo/dodumodu-logo-300w.png` for 1x |
| Logo on white (emails, documents, invoices) | `logo/dodumodu-logo-1200w-white.png`, `logo/dodumodu-logo-600w.jpg` |

| **Favicon** (the first "dod": cart-D, leaf ring, cart-D) | `favicon/favicon.svg` (any size), `favicon/favicon.ico` (16/32/48), `favicon/favicon-32.png`, `-48`, `-192`, `-512`; `favicon/apple-touch-icon.png` (180, white) |

The pages already carry the "dod" favicon inline (`favicon/favicon-inline.svg` is that lean copy: no extra request).

PNG keeps edges and transparency crisp (flat-colour art compresses very small). JPG is for places that refuse PNG.

The icon is the cart-D with the leaf ring; the wordmark is the full DODUMODU logo.

Rebuild after changing a source SVG:

    node tools/render-masters.mjs /tmp/brand-masters      # needs Playwright
    python3 tools/build-brand.py /tmp/brand-masters .     # needs Pillow
