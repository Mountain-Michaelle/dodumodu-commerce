# Blog

The blog is a set of **static pages built from markdown files** in `content/blog/`. There is no database table, no migration and no
admin screen: a post is a file, so it is reviewed and versioned like code, and every page is served by Cloudflare without running the
Worker. Blog pages ship **no JavaScript** and run under a policy with one hashed stylesheet.

## Writing a post

1. Copy `content/blog/_template.md` to `content/blog/my-post-title.md` (the file name becomes the address: `/blog/my-post-title/`).
2. Fill in the front matter (title, description, date, category, tags) and write the article in Markdown (`##` for sections).
3. Merge to `main`. A change under `content/blog/` starts a storefront deploy by itself (`deploy-storefront.yml`, `push` on `main`).

Useful front matter: `cover` + `coverAlt` (a Media library key or an https address), `products: [glow-serum]` (suggests those products
under the article), `draft: true` (never published), `noindex: true` (a page, but not listed or in the sitemap), `date` in the future
(held back until the first deploy on or after that day), `seoTitle` (a shorter title for search results).

Writer shortcuts in the text: `[text](product:glow-serum)` links a product, `![alt](media:uploads/a.jpg "1200x800 | caption")` shows an
uploaded image through the normal responsive image pipeline. Raw HTML is shown as text, never rendered.

## What gets built

`/blog/` (9 per page, then `/blog/page/N/`), `/blog/category/<name>/`, `/blog/<slug>/`, `/blog/rss.xml`, sitemap entries and JSON-LD.
The homepage header and footer link to `/blog/` only while there is at least one published post.

## Rules the build enforces

Every problem in every file is listed at once and **stops the deploy** (a broken post can never go live): unknown field names (typos),
a missing description or alt text, a bad date, a slug that is reserved (`page`, `category`, `rss`, `feed`, `fast`, `avif`, `lean`) or
used twice. Style hints (title over 65 characters, short articles) are warnings only. A product page cannot take the slug `blog`.

## Code map

`dodumodu_backend/build/blog/*` (front matter, markdown, model, sections, head), `build/render-blog.mjs`, wired in
`scripts/build-site.mjs`; styles `dodumodu_site/shared/styles/blog.css` on the shared `chrome.css` and `product-card.css`;
tests `build/render-blog.test.mjs` and the blog check in `scripts/static-assets.check.mjs`.
