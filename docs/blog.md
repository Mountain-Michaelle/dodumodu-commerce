# Blog (SEO content hub)

Articles are written in the admin **Blog** module, stored in Neon, and published as **static HTML** by the existing storefront build.
Nothing about a visitor's request touches the database.

## How an article goes live

1. Edit (working copy, `blog_posts` columns). Rich HTML is sanitised on the server on every save (`src/services/blogSanitizer.ts`) and again at publish.
2. **Publish** freezes a sanitised snapshot (`blog_posts.published`, `published_hash`). The public site only ever renders snapshots, so editing a published article changes nothing public until you publish again.
3. Publish / unpublish / archive / delete-of-a-live-article create a `site_builds` row and send the usual `storefront-deploy` dispatch. The build fetches `GET /ci/blog` once (bearer `DEPLOY_TRIGGER_SECRET`) and writes `/blog/…` pages, `rss.xml`, `search.json`, `sitemap.xml` (or a sitemap index above 45,000 URLs) and `_redirects` into `public-assets`.
4. If the dispatch fails the admin shows it; `POST /admin/blog/rebuild` retries.

`published_at` never moves after the first publish. `updated` (and sitemap `lastmod`) moves only when the content fingerprint changes; re-publishing identical content is a no-op and triggers no build.

## Pages

| URL | Content |
| --- | --- |
| `/blog/` , `/blog/page/N/` | Archive: every published, indexable article, 9 per page, plain links, category chips, search box |
| `/blog/category/<slug>/` | Category archive |
| `/blog/<slug>/` | Article (no script; strict CSP meta). A noindex article keeps its page but is not listed, linked or in the sitemap |
| `/blog/rss.xml`, `/blog/search.json` | Feed and the lazy search index (fetched only when someone searches) |
| `/#blog` | Homepage section: the 3–5 manually featured articles (`featured` + `featured_order`, max 5) and a link to `/blog/` |

Video: a video marker becomes a 16:9 box holding the thumbnail link (the no-script player). An article that has one also loads `blogvideo.<hash>.min.js` (about 1.6 KB gzipped, source in `dodumodu_site/shared/scripts/blog/`: `videoProviders.js` is the per-site table, `inView.js` the scroll watcher, `videoFrame.js` one player, `videoPlayer.js` the entry). The real player is created only when the box is half on screen, starts muted, pauses when it scrolls away or the tab is hidden, stays paused if the reader paused it, and is never created for readers who prefer reduced motion or save data (they tap). The page CSP then adds `frame-src` for only the providers used on that page. To support another site, add one entry to `videoProviders.js` and its frame origin to `VIDEO_FRAME_ORIGINS` in `build/render-blog.mjs`.

Speed: article pages ship inline CSS, no web fonts, no script (except the video player when there is a video), lazy responsive images with sizes, and an eager high-priority cover image. (No `content-visibility`: it blanks sections while scrolling on low-memory Android; the site's tests forbid it.)

Search: the archive form works without JavaScript (`/blog/?q=`); the one small script (`blogsearch.<hash>.min.js`, ES2015) loads `search.json` on demand.

## SEO rules enforced at publish

Hard blockers: title ≥ 10 chars, valid non-reserved slug, excerpt ≥ 50, body ≥ 300 chars of text, cover image alt text, author, complete video details,
related/CTA products must be active, SEO title/description unique across live articles, at most 5 featured. The search-intent checklist
(`POST /admin/blog/seo-check`) has no numeric score. Most of it is advice, but the rules in `src/services/blogGates.ts` (the `GATES` table:
focus question and intent, title/description length, topic in title, opening, depth, headings, 2+ internal links incl. one to another article,
a product link, alt text on every body picture, keyword stuffing, and the skincare-claims guard in `RISKY_CLAIMS`: "cures", "guaranteed",
"100% safe", "NAFDAC approved" ...) are **required to publish**; the checklist tags them "Required to publish".
An **admin** may publish past a rule by giving a written reason of 20+ characters (`overrides` on `POST /blog/:id/publish`); non-admins get 403.
Each override is logged as `blog.gate.override` (post, slug, check, reason). Setting `BLOG_PUBLISH_GATES=off` disables all gates.
Gates apply only to publish/republish, never to saving drafts, previewing or unpublishing. Add a rule by adding a row to `GATES`.
Canonical overrides are respected in `<link rel=canonical>`; an article whose canonical points elsewhere is not in the sitemap.

Changing the slug of a once-live article records a 301 in `blog_slug_redirects` (emitted via `_redirects` while the article is live).

## Permissions

`blog.view/add/change/publish` (admin + general), `blog.delete` and rebuild are admin-only. Legacy: `blog:read|write|publish`.

## Comments, likes and replies (P1 — not active)

Comments will be readable by everyone, while commenting, liking and nested replies require a **customer** account and moderation. Neither exists yet,
so there are no tables or routes. Design when they arrive: separate `customer` auth (never admin auth), `blog_comments(post_id, customer_id, parent_id, status)`
with moderation states, comments rendered via a small lazy API call per article (never per-view into static HTML), rate limits and Turnstile on write.

## Deployment checklist

1. Apply migration `0053_blog_cms.sql` to Neon with the normal migration flow, then deploy the Worker.
2. Merge; the next storefront build picks up published posts. No posts published = no blog pages and no blog nav link.

## Code view (HTML)

The editor's HTML and Split views use CodeMirror 6 (`dodumodu_site/shared/scripts/admin/codeview/`). It is built into its own file
(`admincm.<hash>.min.js`) and fetched only the first time someone opens the code view; the visual editor does not load it.

- The `<textarea>` stays the single source of truth. `admin/codeView.js` wraps its `value` so every existing read (save, switch view,
  live preview) gets the editor's latest text and every write (loading an article, inserting a video) updates the editor.
  Editor to textarea syncing is debounced (150 ms). Folding is visual only; the text is always the full HTML.
- Entering from the visual view tidies the HTML once (`format.js`: 2-space indent, one block tag per line). It only moves whitespace next
  to block tags, keeps `<pre>`, `<textarea>`, `<script>`, `<style>` and inline text as written, and returns the original untouched if the
  tags look unusual or the result differs once whitespace is ignored.
- `<style>` contents are tidied too (one declaration per line); if braces do not balance they are left exactly as written.
- Writing tools: line highlight, matching-word highlight, find and replace (Ctrl+F), auto-closing tags (typing `>` adds `</tag>`),
  a Format button (Shift+Alt+F, undoable) and an "Insert block" menu (note boxes, two columns, button link, pull quote, Q and A,
  checklist, divider) that only uses styling the blog accepts. The editor file starts downloading when the pointer rests on the
  HTML/Split button, so the first open is quicker.
- The editor lives in a shadow root so its styles are a constructed stylesheet (the admin CSP forbids inline `<style>`). A browser without
  that support keeps the plain textarea.
- Versions are pinned exactly in `dodumodu_site/package.json`. The live preview is built with `inertInto` (scripts, event handlers and
  styles removed), so pasted scripts never run.
