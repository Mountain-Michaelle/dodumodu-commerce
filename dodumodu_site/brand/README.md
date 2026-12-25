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


## Favicon (the Dodumo badge: amber badge, white cart-D)

Source of truth: `source/dodumo-favicon.svg`. Everything in `favicon/` is generated from it:

    node tools/build-favicon.mjs        # needs `sharp` (installed in dodumodu_backend)

| File | Used for |
|---|---|
| `favicon.svg` | modern browser tabs (any size) |
| `favicon.ico` (16/32/48) | older browsers, and crawlers that ask for `/favicon.ico` |
| `favicon-48.png`, `-96.png`, `-192.png`, `-512.png`, `-32.png` | Google search results (needs a multiple of 48 px), Android, the Organization `logo` (512) |
| `apple-touch-icon.png` (180, opaque amber) | iOS home screen |

The publish build copies this whole folder to the **site root** (`/favicon.ico`, `/favicon.svg`, `/apple-touch-icon.png` ...), every page links it, and the
deploy verifier checks they are served. There is no inline icon in any page any more. The home page's JSON-LD names the site "Dodumo" and points its
Organization `logo` at `/favicon-512.png`: that is what Google uses for the site name and the icon beside the result.

PNG keeps edges and transparency crisp (flat-colour art compresses very small). JPG is for places that refuse PNG.

The icon is the cart-D with the leaf ring; the wordmark is the full DODUMODU logo.

Rebuild after changing a source SVG:

    node tools/render-masters.mjs /tmp/brand-masters      # needs Playwright
    python3 tools/build-brand.py /tmp/brand-masters .     # needs Pillow
