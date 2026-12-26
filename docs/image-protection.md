# Image protection

Nothing here is real security (a screenshot always works). Two layers:

1. **On the page** (no setup, no script, no extra download), **review photos and WhatsApp screenshots only**: these pictures take no touch, click or drag of their own
   (`pointer-events: none`, no iOS callout, no selection, no drag, in `testimonials.css`), and a clear layer sits over the screenshot grid, so a right-click or long-press lands on
   the card and the browser offers no "Save image" / "Copy image" for them. The normal menu (including **Inspect**) still works. The gallery, hero, product cards and
   blog pictures are left completely normal (clickable, and saveable like any web image); for those the Cloudflare rule below is the protection.
2. **When the image link is opened directly** (this page): the visitor sees a copy with a translucent **"dodumo stores"** watermark tiled over most of the picture
   (rows alternate forward and upside-down). The storefront never loads that copy, so a normal page view is exactly as before.

**Limit:** someone who opens Inspect, finds the picture's address and opens it hits layer 2 and gets the watermarked copy. Someone who reads the Network tab sees the
clean file the page downloaded, and a screenshot is always possible; no website can prevent those.

## Choosing which images are protected

Media page -> tick images (or the heading checkbox for the whole page) -> the bar that appears shows **Protect** / **Leave open** / **Clear**. The selection survives paging and search until cleared.
Protected images show a dark padlock badge on the thumbnail and a **Protected** label; the rest say **Open**.

- **New product, review and Media-page uploads are protected by default** (blog and category uploads stay open). Pass `protectNew: true` to `adminImageUploader` to protect other screens.
- The Cloudflare rule cannot tell which images are protected, so it sends EVERY direct open to the twin (`key.wm.webp`). What differs is what the twin holds:
  protected = the watermarked copy drawn in your browser; open = a plain copy of the image made by the server. An open image therefore costs one extra
  stored file the size of the image. Switching an image either way rewrites its twin (cached for an hour, not a year, so a change shows within an hour).
- **After this release:** every existing image shows **Open** until you choose. Images that already had a watermarked copy keep serving it until you
  choose; images with no copy at all give a 404 on a direct open. Select them all, then Protect or Leave open, once.
- Protecting reads the image through an `<img>` (so the rule hands the browser the clean file, not the watermark) and needs your image domain to send CORS
  headers for the console's origin (R2 -> bucket -> Settings -> CORS Policy).

**Live links:** on the Media page the preview and the file name are links that open the image's public address in a new tab (`?view=1` is added so the
browser's own cached copy of the plain address, kept for a year, is not shown instead). What opens is what a visitor opening the link sees: the
watermarked copy for a protected image, the clean one for an open image.
If you test by right-clicking a picture on a page and choosing "Open image in new tab", your browser can show its cached clean copy; use the live link,
a private window, or another device.

## How the watermarked copy is made and stored

- When you upload an image in the console, the browser also draws a small WebP copy (max 1200 px, about 50-80 KB) with the watermark and sends it
  with the upload. It is stored next to the image at the same key with `.wm.webp` instead of the extension:
  `uploads/1700-abc-photo.webp` -> `uploads/1700-abc-photo.wm.webp`.
- Nothing is drawn on the server, so no Worker CPU is used. A bad or missing copy never fails an upload (that image just is not protected yet).
- Deleting an image deletes its copy.
- **Existing images:** tick them on the Media page and choose Protect or Leave open (see above); the copies are made in your browser, one at a time (keep the tab open).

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
          or http.user_agent contains "Slackbot" or http.user_agent contains "Googlebot" or http.user_agent contains "Google-InspectionTool"
          or http.user_agent contains "GoogleOther" or http.user_agent contains "Storebot-Google" or http.user_agent contains "AdsBot-Google"
          or http.user_agent contains "bingbot" or http.user_agent contains "DuckDuckBot" or http.user_agent contains "YandexBot"
          or http.user_agent contains "Applebot" or http.user_agent contains "Pinterest"))
```

Replace `YOURSITE.com` with your domain, and `/media/uploads/` with your image path if you changed `IMAGE_KEY_PREFIX` or serve images from the domain root
(for example `/uploads/`).

**Then** -> Path -> **Rewrite to** -> Dynamic:

```
wildcard_replace(http.request.uri.path, "/media/uploads/*.*", "/media/uploads/${1}.wm.webp")
```

### The storefront serves images from /media on the main domain

dodumo.com's own pages load their pictures from `dodumo.com/media/uploads/...` (the Worker route), not from `media.dodumo.com`, so the rule above never saw them.
Production has a second rule, "Watermark direct image links (storefront /media)", that matches host `dodumo.com` and path `/media/uploads/`, and rewrites to the same
`.wm.webp` twin. It is the safe way round: it fires only when the browser says the picture is being opened as a page (`Sec-Fetch-Dest: document/iframe/embed/object`) or
hot-linked from another site (`image` + `cross-site`). A browser or proxy that sends no such headers gets the normal picture, so no customer is ever shown a watermark on
the page. Crawlers and link-preview bots are excluded by name.

### What each part decides

| Request | Result |
|---|---|
| An `<img>` on your site (modern browser: `Sec-Fetch-Dest: image`, same site) | clean image |
| An `<img>` on your site in an older or proxy browser (no Fetch-Metadata headers, but an image `Accept` and your site as Referer) | clean image |
| Link opened directly, "Open image in new tab", typed address (`Sec-Fetch-Dest: document`) | watermarked copy |
| Another website hot-linking it (`Sec-Fetch-Site: cross-site`) | watermarked copy |
| curl, scrapers, download managers (no image `Accept`, no Referer) | watermarked copy |
| WhatsApp / Facebook / Google / Telegram link previews and crawlers | clean image (so previews stay clean) |

**SEO check after adding it:** Search Console -> URL Inspection -> a product page -> Test live URL -> View tested page; the screenshot and images should load normally.

**The console must use the image domain.** The Worker puts `IMAGE_DELIVERY_BASE` (for example `https://media.dodumo.com`) into the console page, so the Media page's live links and **Check protection** go through the Cloudflare rule. If that variable were `/media`, they would use the Worker's own image route, which never sees the rule, and protection would look broken.

**Check it:** Media page -> **Check protection** (it tests a protected image) says whether the rule is turning a direct fetch into the watermarked copy.

### Things to know

- **Nothing shows until three things are true:** this release is deployed, the image has its copy (new uploads get one; older ones need Protect or Leave open on the Media page), and the rule above is added. If a link shows no watermark, **Check protection** tells you which one is missing.
- **Give every image a twin first** (tick the heading checkbox on each page, then Protect or Leave open). An image with no twin gets a 404 when opened directly (it never breaks the storefront, which loads the clean file).
- **Spoofable by design.** Anyone can fake headers, or screenshot the page. This removes the easy copies, not the determined ones.
- **Not covered:** direct visits to `/cdn-cgi/image/...` transform URLs and resized `.wNNN` derivative files (this console does not create those).
- **Untested end-to-end here.** The rule runs on Cloudflare and cannot be exercised from the build; after adding it, open an image link in a new tab (watermark
  expected), then reload a product page (clean images expected), and check a WhatsApp link preview. To switch the whole thing off, disable the rule.
