import type { Env } from "../env";
import { createDb } from "../db";
import { publishesRepo } from "../data/publishesRepo";
import * as site from "../generated/site";
import { renderProductWith } from "../../build/render-core.mjs";
import { deliveryService } from "./deliveryService";

/**
 * The product pages customers get, durable across rebuilds.
 *
 * A page baked into this Worker by a publish build is served as it is (no database read). A rebuild that did not
 * run the publish step (the application build, a Cloudflare git deploy) bakes nothing, and used to turn every
 * published product into a 404. Now a slug that is not baked is rendered from its newest VERIFIED snapshot in the
 * database, using THIS build's template, hashed JS/CSS and CSP, so the page always matches the code it ships with.
 * Publishing is still the only way a snapshot becomes verified, and rebuilding never changes which one that is.
 *
 * The rendered page is kept in memory per isolate for a short time; `fresh` bypasses it (status checks).
 */
export type LivePage = { html: string; etag: string; publishRef: string | null; source: "baked" | "database"; botCheckEnabled: boolean; lazyCss?: string };

const TTL_MS = 30_000;
const cache = new Map<string, { page: LivePage; expires: number }>();

type Parts = {
  css: string; jsPath: string; csp: string; buildId: string; siteUrl: string; deliveryBase: string; imageMode: string;
  sprite: string; runtimeConfig: string; inlineScripts: string; turnstileSiteKey: string; maxOrderQuantity: string;
};

const parts = (): Parts => JSON.parse((site as { PAGE_PARTS?: string }).PAGE_PARTS ?? "{}") as Parts;
const template = (): string => (site as { PRODUCT_TEMPLATE?: string }).PRODUCT_TEMPLATE ?? "";

async function etagOf(html: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(html));
  return `"${[...new Uint8Array(digest)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("")}"`;
}

type Baked = { html: string; etag: string; publishRef?: string; botCheckEnabled?: boolean; lazyCss?: string };
// The baked map is parsed ONCE per Worker instance. It used to be re-parsed (every page's HTML) on every single request.
let bakedMap: Record<string, Baked> | null = null;
function baked(slug: string): Baked | null {
  bakedMap ??= JSON.parse(site.PRODUCTS ?? "{}") as Record<string, Baked>;
  return bakedMap[slug] ?? null;
}

/**
 * The database fallback (rendering a page from its saved snapshot) exists only for a slug this build did NOT bake, and
 * STOREFRONT_DB_FALLBACK="off" removes it completely: then no page view, home page or sitemap ever reads the database.
 * A page that IS baked never reaches it either way.
 */
export const dbFallbackAllowed = (env: Pick<Env, "STOREFRONT_DB_FALLBACK">): boolean => String(env.STOREFRONT_DB_FALLBACK ?? "").trim().toLowerCase() !== "off";

export async function livePage(env: Env, slug: string, opts: { fresh?: boolean } = {}): Promise<LivePage | null> {
  const b = baked(slug);
  if (b) return { html: b.html, etag: b.etag, publishRef: b.publishRef ?? null, source: "baked", botCheckEnabled: b.botCheckEnabled !== false, lazyCss: b.lazyCss };

  if (!dbFallbackAllowed(env)) return null; // switched off: an unbaked slug is simply not served, and nothing here touches the database

  const hit = cache.get(slug);
  if (!opts.fresh && hit && hit.expires > Date.now()) return hit.page;
  if (!template() || !env.DATABASE_URL) return null;

  const row = await publishesRepo.latestLiveBySlug(createDb(env.DATABASE_URL), slug);
  if (!row) { cache.delete(slug); return null; }
  const p = parts();
  // Who gets free delivery is a rule of this server, not of the day the product was published: the page always carries the CURRENT list,
  // so an older snapshot (or one frozen before the list existed) can never make the delivery note disagree with how the order is classified.
  const snapshot = { ...(row.payload as object), publishRef: row.publishRef, freeDeliveryStates: deliveryService.freeDeliveryStates() };
  const out: { lazyCss?: string } = {};
  const html = renderProductWith(template(), snapshot, {
    out,
    css: p.css, jsPath: p.jsPath, csp: p.csp, buildId: p.buildId,
    // The deployed address wins: the application build may have run before SITE_URL existed.
    siteUrl: (env.SITE_URL ?? p.siteUrl ?? "").trim().replace(/\/+$/, ""),
    deliveryBase: p.deliveryBase, imageMode: p.imageMode, sprite: p.sprite, runtimeConfig: p.runtimeConfig,
    inlineScripts: p.inlineScripts, turnstileSiteKey: p.turnstileSiteKey, maxOrderQuantity: p.maxOrderQuantity,
  });
  const page: LivePage = { html, etag: await etagOf(html), publishRef: row.publishRef, source: "database", botCheckEnabled: (row.payload as { botCheckEnabled?: boolean }).botCheckEnabled !== false, lazyCss: out.lazyCss || undefined };
  cache.set(slug, { page, expires: Date.now() + TTL_MS });
  return page;
}

/** Every slug a customer can reach: baked pages plus verified snapshots. Never throws (the sitemap must not fail). */
export async function liveSlugs(env: Env): Promise<string[]> {
  const slugs = new Set(Object.keys(JSON.parse(site.PRODUCTS ?? "{}") as object));
  try {
    if (env.DATABASE_URL && dbFallbackAllowed(env)) for (const s of await publishesRepo.liveSlugs(createDb(env.DATABASE_URL))) slugs.add(s);
  } catch { /* baked pages alone are still a correct sitemap */ }
  return [...slugs];
}
