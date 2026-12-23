// Real-browser check of a blog article (Chromium): the headline block, cover and text share one column, and a video shows a loading ring
// from the moment its player is requested until it has loaded (thumbnail stays underneath), after warming the provider connection.
// The markup mirrors build/blog/sections.mjs (article) and build/blog/body.mjs (video); the CSS and script are the built ones.
// Run: npm run test:storefront:browser   (needs `npm run build` in dodumodu_site first)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const DIST = join(dirname(fileURLToPath(import.meta.url)), "../../../dodumodu_site/dist");
const CSS = readdirSync(DIST).find((f) => /^blog\.[a-f0-9]+\.min\.css$/.test(f));
const VIDEO_JS = readdirSync(DIST).find((f) => /^blogvideo\..*\.min\.js$/.test(f));
const THUMB = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="720" height="405"><rect width="720" height="405" fill="#a33"/></svg>');
const figure = (id) => `<figure class="video" data-video="youtube:${id}" data-video-title="Clip ${id}"><div class="video-frame"><a class="video-link" href="https://www.youtube.com/watch?v=${id}"><img src="${THUMB}" alt="" width="720" height="405"><span class="video-play" aria-hidden="true"></span></a></div><figcaption class="video-caption">Watch</figcaption></figure>`;
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/${CSS}"></head><body>
<article><div class="wrap"><header class="post-head"><p class="kicker"><a href="#">Skincare</a></p><h1>A long enough headline to wrap onto a second line on phones</h1><p class="post-lead">Lead paragraph.</p></header>
<figure class="cover"><div class="cover-box"><img src="${THUMB}" alt=""></div></figure>
<div class="post-wrap"><div class="prose"><p>${"Text. ".repeat(60)}</p><div style="height:600px"></div>${figure("abc123")}<p>After.</p></div></div></div></article>
<script src="/${VIDEO_JS}" defer></script></body></html>`;

let server, base, browser;
before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/") return res.writeHead(200, { "content-type": "text/html" }).end(PAGE);
    try { const body = readFileSync(join(DIST, req.url.slice(1))); res.writeHead(200, { "content-type": req.url.endsWith(".css") ? "text/css" : "text/javascript" }).end(body); }
    catch { res.writeHead(404).end(); }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); });

for (const [name, width] of [["phone", 360], ["tablet", 820], ["desktop", 1366]]) {
  test(`Blog article (${name}): headline, cover and text start and end at the same edges`, async () => {
    const page = await (await browser.newContext({ viewport: { width, height: 800 } })).newPage();
    await page.goto(base);
    const box = (sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left * 10) / 10, Math.round(r.right * 10) / 10]; });
    const text = await box(".post-wrap"), head = await box(".post-head"), cover = await box(".cover");
    assert.deepEqual(head, text, "headline block matches the text column");
    assert.deepEqual(cover, text, "cover matches the text column");
    await page.close();
  });
}

test("Blog video: a loading ring over the thumbnail while the player loads, gone and faded in once it has; the connection is warmed ahead", async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, reducedMotion: "no-preference" });
  const page = await ctx.newPage();
  let release;
  const gate = new Promise((r) => { release = r; });
  await page.route("https://www.youtube-nocookie.com/**", async (route) => { await gate; await route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><body style='margin:0;background:#000'>player</body>" }); });
  await page.goto(base);
  await page.waitForTimeout(300);
  const top = await page.$eval("figure.video", (e) => e.getBoundingClientRect().top);
  assert.ok(top > 850 && top < 1550, `test page puts the video between one and two screens down (${top})`);
  // 800px ahead of the screen: preconnect is already in the head, nothing is mounted yet
  assert.equal(await page.$$eval("head link[rel=preconnect][href='https://www.youtube-nocookie.com']", (l) => l.length), 1, "provider connection warmed before the video is on screen");
  assert.equal(await page.$("figure.video iframe"), null, "no player is built until the video is on screen");
  assert.equal(await page.$(".video-loading"), null);
  await page.evaluate(() => document.querySelector("figure.video").scrollIntoView({ block: "center" }));
  await page.waitForSelector(".video-loading");
  const during = await page.evaluate(() => {
    const f = document.querySelector("figure.video"), spin = document.querySelector(".video-spin");
    return {
      ring: getComputedStyle(spin).animationName, status: document.querySelector(".video-loading").getAttribute("role"),
      thumb: getComputedStyle(f.querySelector(".video-link")).display, iframeOpacity: getComputedStyle(f.querySelector("iframe")).opacity,
      play: getComputedStyle(f.querySelector(".video-play")).display, ready: f.classList.contains("video-ready"),
      box: f.querySelector(".video-frame").getBoundingClientRect().height,
    };
  });
  assert.equal(during.ring, "vspin", "the ring turns");
  assert.equal(during.status, "status");
  assert.equal(during.thumb, "block", "the thumbnail stays visible while loading");
  assert.equal(during.iframeOpacity, "0", "the empty player frame is not shown");
  assert.equal(during.play, "none", "no play button under the ring");
  assert.equal(during.ready, false);
  release();
  await page.waitForFunction(() => document.querySelector("figure.video").classList.contains("video-ready"));
  await page.waitForTimeout(400);
  const after = await page.evaluate(() => { const f = document.querySelector("figure.video"); return { spinner: !!document.querySelector(".video-loading"), op: getComputedStyle(f.querySelector("iframe")).opacity, thumb: getComputedStyle(f.querySelector(".video-link")).display, box: f.querySelector(".video-frame").getBoundingClientRect().height }; });
  assert.equal(after.spinner, false, "the ring is removed once loaded");
  assert.equal(after.op, "1");
  assert.equal(after.thumb, "none");
  assert.equal(after.box, during.box, "the box never changes size");
  await ctx.close();
});

test("Blog video: reduced motion shows a still arc (the site-wide rule stills animations), still visible as the loading mark", async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  await page.route("https://www.youtube-nocookie.com/**", () => {}); // never answers
  await page.goto(base);
  await page.evaluate(() => document.querySelector("figure.video").scrollIntoView({ block: "center" }));
  // reduced motion skips autoplay, so tap the thumbnail to request the player
  await page.click(".video-link");
  await page.waitForSelector(".video-loading");
  assert.equal(await page.$eval(".video-spin", (e) => getComputedStyle(e).animationName), "none");
  assert.equal(await page.$eval(".vs-arc", (e) => getComputedStyle(e).animationName), "none");
  assert.equal(await page.$eval(".video-loading", (e) => getComputedStyle(e).display), "flex", "the mark is still shown");
  await ctx.close();
});
