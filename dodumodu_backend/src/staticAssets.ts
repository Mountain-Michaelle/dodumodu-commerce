// Storefront static assets served directly by the Worker in production.
// Production has no Cloudflare Pages/static middleware, so the Worker must
// serve the customer JS bundle, robots.txt, sitemap.xml, and
// media. These are inlined here rather than read from disk at request time.

export function robotsTxt(siteUrl: string): string {
  const base = siteUrl ? siteUrl.replace(/\/+$/, "") : "";
  const lines = [
    "User-agent: *",
    "Allow: /",
    "Disallow: /admin/",
    "Disallow: /thank-you.html",
    "Disallow: /thank-you",
    "",
  ];
  if (base) lines.push(`Sitemap: ${base}/sitemap.xml`);
  return lines.join("\n") + "\n";
}

/** A page that is not a product (a blog post, say): its path from the site root, and the day it last changed (YYYY-MM-DD). */
export type SitemapExtra = { path: string; lastmod?: string };

/** A sitemap file may hold 50,000 URLs; stay well under it so a growing blog never produces one search engines reject. */
export const SITEMAP_MAX_URLS = 45_000;

const LASTMOD = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/;
const xmlEsc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** What a sitemap may know about a product page: when it last changed, its photos (Google Images), and whether it is hidden. */
export type SitemapProduct = { lastmod?: string; images?: string[]; noindex?: boolean };

function sitemapUrls(siteUrl: string, products: Record<string, unknown>, extra: SitemapExtra[]): string[] {
  const base = siteUrl ? siteUrl.replace(/\/+$/, "") : "";
  const urls = [
    `  <url><loc>${base === "" ? "/" : base + "/"}</loc><changefreq>weekly</changefreq><priority>1.0</priority></url>`,
  ];
  for (const [slug, value] of Object.entries(products)) {
    const info: SitemapProduct = value && typeof value === "object" ? (value as SitemapProduct) : {};
    if (info.noindex) continue; // a page told "noindex" must not be advertised in the sitemap
    const loc = base === "" ? `/${slug}/` : `${base}/${slug}/`;
    const lastmod = info.lastmod && LASTMOD.test(info.lastmod) ? `<lastmod>${info.lastmod}</lastmod>` : "";
    const images = (info.images ?? []).filter((u) => /^https?:\/\//.test(u)).slice(0, 20)
      .map((u) => `<image:image><image:loc>${xmlEsc(u)}</image:loc></image:image>`).join("");
    urls.push(`  <url><loc>${loc}</loc>${lastmod}<changefreq>weekly</changefreq><priority>0.8</priority>${images}</url>`);
  }
  for (const e of extra) {
    const loc = xmlEsc(base === "" ? e.path : `${base}${e.path}`);
    const lastmod = e.lastmod && LASTMOD.test(e.lastmod) ? `<lastmod>${e.lastmod}</lastmod>` : "";
    urls.push(`  <url><loc>${loc}</loc>${lastmod}<changefreq>${e.path === "/blog/" ? "daily" : "monthly"}</changefreq><priority>${e.path === "/blog/" ? "0.7" : "0.6"}</priority></url>`);
  }
  return urls;
}

const urlset = (urls: string[]) => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${urls.join("\n")}
</urlset>
`;

export function sitemapXml(siteUrl: string, products: Record<string, unknown>, extra: SitemapExtra[] = []): string {
  return urlset(sitemapUrls(siteUrl, products, extra));
}

/**
 * The sitemap as FILES. Under the limit it is the single /sitemap.xml it always was (nothing changes for a small site); over it,
 * /sitemap.xml becomes a sitemap INDEX and the URLs move to /sitemap-1.xml, /sitemap-2.xml, ... Each part's lastmod is the newest
 * lastmod inside it, so a crawler can skip the parts that did not change. robots.txt keeps pointing at /sitemap.xml either way.
 */
export function sitemapFiles(siteUrl: string, products: Record<string, unknown>, extra: SitemapExtra[] = [], max = SITEMAP_MAX_URLS): Record<string, string> {
  const urls = sitemapUrls(siteUrl, products, extra);
  if (urls.length <= max) return { "sitemap.xml": urlset(urls) };
  const base = siteUrl ? siteUrl.replace(/\/+$/, "") : "";
  const files: Record<string, string> = {};
  const entries: string[] = [];
  for (let i = 0, part = 1; i < urls.length; i += max, part += 1) {
    const chunk = urls.slice(i, i + max);
    files[`sitemap-${part}.xml`] = urlset(chunk);
    const newest = chunk.map((u) => /<lastmod>([^<]+)<\/lastmod>/.exec(u)?.[1] ?? "").filter(Boolean).sort().pop();
    entries.push(`  <sitemap><loc>${base}/sitemap-${part}.xml</loc>${newest ? `<lastmod>${newest}</lastmod>` : ""}</sitemap>`);
  }
  files["sitemap.xml"] = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.join("\n")}
</sitemapindex>
`;
  return files;
}
