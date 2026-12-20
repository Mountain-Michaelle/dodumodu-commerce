# Image protection

Nothing here is real security (a screenshot always works). Two layers:

1. **On the page** (no setup, no script): photos cannot be dragged out in Chrome, Edge, Safari and Android browsers (`-webkit-user-drag` in `chrome.css`).
   Right-click, long-press and "Save image" work normally, on purpose: customers share product photos on WhatsApp. The storefront loads no script for this.
2. **When the image link is opened directly** (this page): the visitor sees a copy with a translucent **"dodumo stores"** watermark tiled over most of the picture
   (rows alternate forward and upside-down). The storefront never loads that copy, so a normal page view is exactly as before.

**Important limit:** a browser's "Save image as" on a page that has already loaded the picture normally saves the file it already has, which is the clean one.
The watermarked copy reaches: direct opens, "open image in new tab", other sites hot-linking, scrapers, and (where the phone's downloader sends no browser headers) some
phone downloads. It cannot reach a desktop "Save as" of an image already on screen without also putting a visible mark on the page, which was ruled out.

## How the watermarked copy is made and stored

- When you upload an image in the console, the browser also draws a small WebP copy (max 1200 px, about 50-80 KB) with the watermark and sends it
  with the upload. It is stored next to the image at the same key with `.wm.webp` instead of the extension:
  `uploads/1700-abc-photo.webp` -> `uploads/1700-abc-photo.wm.webp`.
- Nothing is drawn on the server, so no Worker CPU is used. A bad or missing copy never fails an upload (that image just is not protected yet).
- Deleting an image deletes its copy.
- **Existing images:** Media page -> **Protect existing images**. It makes the copies in your browser (keep the tab open; safe to run again).
  This needs the console to be allowed to read the images (same-origin `/media`, or CORS on your image domain); the result says how many could not be made.

## The one Cloudflare rule you add (nothing runs in your Worker)

Choosing between the clean image and the copy needs a decision per request, and your images are served without a Worker on purpose. So the decision
is made by a free Cloudflare **URL Rewrite rule**, in front of the cache. It does not start your Worker, so it costs no Worker quota, and the clean
image and the copy are cached separately.

Zone dashboard -> Rules -> Transform Rules -> **Rewrite URL** -> Create rule -> "Rewrite to: Dynamic".
(The zone must be the one that serves your images, for example your own R2 custom domain. It does not work on `*.r2.dev` or `*.pages.dev`.)

**If incoming requests match** (Edit expression):

```
(starts_with(http.request.uri.path, "/media/uploads/")
 and not http.request.uri.path contains ".wm."
 and not (any(http.request.headers["sec-fetch-dest"][*] eq "image")
          and any(http.request.headers["sec-fetch-site"][*] in {"same-origin" "same-site"}))
 and not (len(http.request.headers["sec-fetch-dest"]) eq 0
          and starts_with(http.request.headers["accept"][0], "image/")
          and http.referer contains "YOURSITE.com")
 and not (http.user_agent contains "WhatsApp" or http.user_agent contains "facebookexternalhit" or http.user_agent contains "Facebot"
          or http.user_agent contains "Twitterbot" or http.user_agent contains "LinkedInBot" or http.user_agent contains "TelegramBot"
          or http.user_agent contains "Slackbot" or http.user_agent contains "Googlebot" or http.user_agent contains "bingbot"))
```

Replace `YOURSITE.com` with your domain, and `/media/uploads/` with your image path if you changed `IMAGE_KEY_PREFIX` or serve images from the domain root
(for example `/uploads/`).

**Then** -> Path -> **Rewrite to** -> Dynamic:

```
wildcard_replace(http.request.uri.path, "/media/uploads/*.*", "/media/uploads/${1}.wm.webp")
```

### What each part decides

| Request | Result |
|---|---|
| An `<img>` on your site (modern browser: `Sec-Fetch-Dest: image`, same site) | clean image |
| An `<img>` on your site in an older or proxy browser (no Fetch-Metadata headers, but an image `Accept` and your site as Referer) | clean image |
| Link opened directly, "Open image in new tab", typed address (`Sec-Fetch-Dest: document`) | watermarked copy |
| Another website hot-linking it (`Sec-Fetch-Site: cross-site`) | watermarked copy |
| curl, scrapers, download managers (no image `Accept`, no Referer) | watermarked copy |
| WhatsApp / Facebook / Google / Telegram link previews and crawlers | clean image (so previews stay clean) |

**Check it:** Media page -> **Check protection** says whether the rule is turning a direct fetch into the watermarked copy.

### Things to know

- **Nothing shows until three things are true:** this release is deployed, the image has its copy (new uploads get one; older ones need **Protect existing images**), and the rule above is added. If a link shows no watermark, **Check protection** tells you which one is missing.
- **Do the backfill first.** An image with no copy gets a 404 when opened directly (it never breaks the storefront, which loads the clean file).
- **Spoofable by design.** Anyone can fake headers, or screenshot the page. This removes the easy copies, not the determined ones.
- **Not covered:** direct visits to `/cdn-cgi/image/...` transform URLs and resized `.wNNN` derivative files (this console does not create those).
- **Untested end-to-end here.** The rule runs on Cloudflare and cannot be exercised from the build; after adding it, open an image link in a new tab (watermark
  expected), then reload a product page (clean images expected), and check a WhatsApp link preview. To switch the whole thing off, disable the rule.
