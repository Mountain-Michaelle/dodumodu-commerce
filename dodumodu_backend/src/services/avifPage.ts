// AVIF delivery for the baked pages, as a pure transform of a FINISHED page: every photo that has an AVIF twin among the static files is
// wrapped as <picture><source type="image/avif" ...><img (unchanged)></picture>, and the hero preload is pointed at the AVIF.
//
// Why a transform and not a renderer option: the pages are rendered before the photos are fetched and encoded, and a page rendered by the
// Worker at request time (a product published after the build) has no twin files, so it must stay exactly as it is. Nothing here touches
// the <img>: a browser that cannot decode AVIF ignores the <source> and loads the same WebP as before.
//
// Safety rules (each one is tested):
//  * a candidate is only listed when its twin file exists, so the page never names an AVIF that is not there
//  * an image none of whose candidates has a twin is left alone
//  * a HELD photo (data-src, released after the hero) gets a HELD source (data-srcset): a <source> with a real srcset would make the
//    browser fetch the photo at once and undo the hold
//  * the hero preload gets type="image/avif" so a browser that cannot decode AVIF does not download it for nothing

export type AvifMode = "off" | "ab" | "on";

/** off: WebP everywhere. ab: plus an AVIF copy of each page at /<slug>/avif/ for testing and split traffic. on: every page uses AVIF. */
export function parseAvifMode(raw: string | undefined, whenUnset: AvifMode = "off"): AvifMode {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "") return whenUnset; // an unset repository variable reaches the build as an empty string
  if (v === "off") return "off";
  if (v === "ab" || v === "on") return v;
  throw new Error(`IMAGE_AVIF must be off, ab or on (got "${v.slice(0, 20)}")`);
}

const MEDIA_URL = /^((?:https?:\/\/[^/\s"']+)?)(\/media\/[^?#\s"']*?)\.(?:webp|jpe?g|png)$/i;

/** The AVIF twin's address for a delivered photo, or null when the photo is not one of ours or has no twin. */
export function avifTwin(url: string, has: (path: string) => boolean): string | null {
  const m = url.trim().match(MEDIA_URL);
  if (!m) return null;
  const path = `${m[2]}.avif`;
  return has(path) ? `${m[1]}${path}` : null;
}

const attr = (tag: string, name: string): string | null => {
  const m = tag.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`));
  return m ? m[1] : null;
};

/** "<url> 320w, <url> 640w" -> the same list with each URL replaced by its twin; candidates without a twin are dropped. */
function twinSrcset(srcset: string, has: (path: string) => boolean): string {
  const out: string[] = [];
  for (const entry of srcset.split(/,\s+/)) {
    const [url, ...rest] = entry.trim().split(/\s+/);
    const twin = url ? avifTwin(url, has) : null;
    if (twin) out.push([twin, ...rest].join(" "));
  }
  return out.join(", ");
}

export type AvifResult = { html: string; images: number; preloads: number; urls: string[] };

/** Wrap every photo that has twins and point the hero preload at them. Idempotent: a photo already inside a <picture> is skipped. */
export function avifPage(html: string, has: (path: string) => boolean, opts: { hero?: boolean } = {}): AvifResult {
  // hero=false (the default used by the build): the photo on the first screen (a real src, not held) and its preload stay WebP. A phone
  // decodes AVIF slower than WebP, and for the one photo the visitor is waiting for that shows as a blank box before the image appears.
  const hero = opts.hero === true;
  const urls = new Set<string>();
  const collect = (srcset: string) => { for (const e of srcset.split(/,\s+/)) { const u = e.trim().split(/\s+/)[0]; if (u) urls.add(u); } };
  let images = 0;
  let preloads = 0;

  let out = html.replace(/(<picture\b[^>]*>\s*(?:<source\b[^>]*>\s*)*)?<img\b([^>]*)>/g, (whole, inPicture: string | undefined, attrs: string) => {
    if (inPicture) return whole;
    const held = attr(attrs, "src") === null && attr(attrs, "data-src") !== null;
    if (!held && !hero) return whole;
    const src = attr(attrs, held ? "data-src" : "src");
    const set = attr(attrs, held ? "data-srcset" : "srcset");
    if (!src) return whole;
    const list = twinSrcset(set ?? src, has);
    if (!list) return whole;
    collect(list);
    images += 1;
    const sizes = attr(attrs, "sizes");
    return `<picture><source type="image/avif" ${held ? "data-srcset" : "srcset"}="${list}"${sizes !== null ? ` sizes="${sizes}"` : ""}><img${attrs}></picture>`;
  });

  out = out.replace(/<link\b[^>]*\brel="preload"[^>]*>/g, (tag) => {
    if (!hero || attr(tag, "as") !== "image" || attr(tag, "type") !== null) return tag;
    const href = attr(tag, "href");
    const set = attr(tag, "imagesrcset");
    const list = set !== null ? twinSrcset(set, has) : "";
    const hrefTwin = href ? avifTwin(href, has) : null;
    if (!hrefTwin && !list) return tag;
    if (list) collect(list);
    if (hrefTwin) urls.add(hrefTwin);
    preloads += 1;
    let next = tag.replace(/\shref="[^"]*"/, ` href="${hrefTwin ?? list.split(/\s+/)[0]}"`);
    if (set !== null) next = next.replace(/\simagesrcset="[^"]*"/, list ? ` imagesrcset="${list}"` : "");
    return next.replace(/\sas="image"/, ' as="image" type="image/avif"');
  });

  return { html: out, images, preloads, urls: [...urls] };
}

/** The AVIF copy is for testing and ad traffic: search engines skip it (its canonical already names the main page). */
export function markNoindex(html: string): string {
  const robots = /<meta name="robots" content="[^"]*">/;
  if (!robots.test(html)) throw new Error("avif page: the page has no robots <meta> to mark the AVIF copy noindex");
  return html.replace(robots, '<meta name="robots" content="noindex, follow">');
}

/** Every AVIF the page names must be a file that ships: a page that names a missing photo is a broken image for every AVIF browser. */
export function assertAvifShips(urls: string[], has: (path: string) => boolean, label: string): void {
  const missing = urls.filter((u) => !has(u.replace(/^https?:\/\/[^/]+/, "")));
  if (missing.length) throw new Error(`${label}: the page names ${missing.length} AVIF file(s) that are not shipped (${missing.slice(0, 3).join(", ")})`);
}
