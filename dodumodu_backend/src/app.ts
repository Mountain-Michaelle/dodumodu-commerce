// The application itself — every route, with no runtime in it. This module is
// imported by BOTH entry points (src/index.ts for the Worker, src/node.ts for
// local Node), so there is exactly one copy of the routing, the middleware and
// the services in the repository, and switching environments switches the
// entry point and the config — never this file.
import { markWork } from "./services/idleGate";
import { isSchemaBehind } from "./shared/schemaDrift";
import { Hono, type Context, type Next } from "hono";
import { cors } from "hono/cors";
import { isOriginAllowed } from "./originAllowed";
import { resolveOrderApi, isOrderPath } from "./config/orderApi";
import type { Env } from "./env";
import { apiRateLimit, adminRateLimit, adminWriteRateLimit } from "./middleware/rateLimit";
import { catalogRoute } from "./routes/catalog";
import { ordersRoute } from "./routes/orders";
import { cartRoute } from "./routes/cart";
import { paymentsRoute } from "./routes/payments";
import { adminRoute } from "./routes/admin";
import { ciRoute } from "./routes/ci";
import { productPageHandler, richCopyHandler } from "./routes/productPage";
import { livePage, liveSlugs } from "./services/livePage";
import { PUBLIC_ORIGIN_HEADER } from "./auth/public-origin";
import { authRoute as adminAuthRoute, adminRoute as adminAuthAdminRoute } from "./auth/routes";
import { adminBasePath, isLegacyAdminPath, rewriteAdminHtml, withImageBase } from "./config/adminBase";
import { loadSession } from "./auth/middleware";
import { adminAuthEnabled } from "./auth/config";
import { ADMIN_CONSOLE_HTML } from "./generated/adminPages";
import { getSidToken } from "./auth/ctx";
import { monthlyKpiSnapshotsRoute } from "./routes/monthlyKpiSnapshots";
import { clientErrorRoute } from "./routes/clientError";
import { orderTimingRoute } from "./routes/orderTiming";
import { visitorAnalyticsRoute } from "./routes/visitorAnalytics";
import { visitorRetentionRoute } from "./routes/visitorRetention";
import * as site from "./generated/site";
import { robotsTxt, sitemapXml } from "./staticAssets";
import { homeAssetHandler, homeHandler } from "./routes/home";
import { HTTPException } from "hono/http-exception";
import { logError, logWarn } from "./shared/logger";
import { reportConfigOnce } from "./config/configCheck";
import { securityHeaders } from "./middleware/securityHeaders";

/**
 * The CORS allowlist, from ALLOWED_ORIGINS (comma separated). Scoped to exact
 * origins — never '*' — because the API takes real customer details and hands
 * back order state. An entry may be a wildcard subdomain ("*.pages.dev") for
 * the Cloudflare Pages preview domain; everything else must match exactly, so a
 * new origin has to be added here on purpose rather than inherited.
 */
export { isOriginAllowed };

export const app = new Hono<{ Bindings: Env }>();

// Browser protections (CSP, frame, HSTS, nosniff, referrer) on every response; see middleware/securityHeaders.ts.
app.use("*", securityHeaders());

// Names (never values) of anything misconfigured in production, logged once per isolate. A report only: each
// feature already refuses on its own, so a gap here never takes the storefront down.
app.use("*", async (c, next) => {
  reportConfigOnce(c.env as unknown as Record<string, unknown>, (problems) => logWarn("config_problems", { problems: problems.join("; ") }));
  await next();
});

// Last line of defence: any fault no route handled is logged (Cloudflare Workers Logs) with
// the method, path and cf-ray, and the client gets the same bland 500 as before - no message,
// stack or query string ever leaves the server.
app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse();
  let path = "";
  try { path = new URL(c.req.url).pathname; } catch { /* malformed URL: log without it */ }
  if (isSchemaBehind(err)) logError("schema_behind", err, { method: c.req.method, path });
  else logError("unhandled_error", err, { method: c.req.method, path, ray: c.req.header("cf-ray") ?? null });
  return c.text("Internal Server Error", 500);
});

// §3 Phase 0, step 8, option (b): if Pages and the Worker end up on different
// subdomains, CORS must be scoped to the exact Pages origin — never '*'.
// The allowlist itself is configuration (ALLOWED_ORIGINS): local dev lists
// http://localhost, production lists the real domain. If you put both on the
// same domain via a Worker route instead, this middleware simply passes.
app.use("*", cors({
  origin: (origin, c) => (isOriginAllowed(origin, c.env?.ALLOWED_ORIGINS) ? origin : ""),
  allowMethods: ["GET", "POST", "PATCH", "PUT", "OPTIONS"],
}));

app.get("/health", (c) => c.json({ ok: true }));

// Both public page views are anonymous traffic that reaches the database, so
// both are limited. A snapshot cache in front of /published is what makes that
// traffic cheap, not what makes it ignorable.
app.use("/page-data/*", apiRateLimit);
app.use("/published/*", apiRateLimit);
app.route("/", catalogRoute);

// /create-order is deliberately NOT wrapped in apiRateLimit.
//
// That limiter keys on `api:${ip}` and reads ONLY the request header, so it
// cannot see the idempotency key and cannot tell a retry from a flood. It
// could therefore refuse a legitimate order, and - worse - refuse a legitimate
// RETRY of an order already created, which is exactly what happens when a
// customer's connection drops mid-checkout. It also shared its bucket with
// /page-data, so page reads could exhaust a customer's order budget.
//
// Order-form abuse is handled by orderGuard (src/middleware/orderGuard.ts),
// which checks idempotency FIRST and judges activity on correlated multi-signal
// evidence rather than a request count.
// The Worker's own time for an order request, as a Server-Timing header. The storefront reads it (same origin) and reports it with the
// order's network timings (POST /order-timing), so "network" and "server" can be told apart. A number only; never changes the answer.
app.use("*", async (c, next) => {
  if (c.req.method !== "POST" || !isOrderPath(new URL(c.req.url).pathname, resolveOrderApi(c.env))) return next();
  const t0 = Date.now();
  await next();
  try { c.res.headers.set("Server-Timing", `app;dur=${Date.now() - t0}`); } catch { /* an immutable response simply goes without */ }
});
// A customer starting or finishing a payment is the only thing that gives the five-minute run any work, so it leaves a marker
// (services/idleGate.ts). Fire-and-forget: it never delays or fails the request.
app.use("*", async (c, next) => {
  try {
    const path = new URL(c.req.url).pathname;
    const method = c.req.method;
    const payment = path.startsWith("/paystack") || path.startsWith("/api/cart/") || path.startsWith("/opay");
    if ((method === "POST" && isOrderPath(path, resolveOrderApi(c.env))) || (payment && (method === "POST" || method === "GET"))) {
      c.executionCtx.waitUntil(markWork(c.env));
    }
  } catch { /* no execution context (a test) or an unreadable URL: the heartbeat run still covers it */ }
  return next();
});
app.route("/", ordersRoute);
app.route("/", cartRoute);

// Webhook + reconcile are authenticated by signature/shared secret, not the
// general per-IP limiter — provider webhook retries and scheduled reconciliation
// should not compete with customer traffic for the same bucket.
app.use("/payment-status/*", apiRateLimit);
app.use("/paystack/retry", apiRateLimit);
app.use("/paystack/callback", apiRateLimit);
app.route("/", paymentsRoute);
app.route("/", monthlyKpiSnapshotsRoute);
app.route("/", clientErrorRoute);
app.route("/", orderTimingRoute);
app.route("/", visitorAnalyticsRoute);
app.route("/", visitorRetentionRoute);
// Deploy pipeline (GitHub Actions) <-> Worker. Bearer-secret only and outside the admin namespace.
app.route("/ci", ciRoute);

// The admin console gets its OWN limits, not the customer ones.
  //
  // This replaces `app.use("/admin/*", apiRateLimit)`, which was a category error:
  // apiRateLimit keys on `api:${ip}` - the same bucket as /page-data,
  // /published and /create-order - and its default ceiling is 20/min. Locally
  // every request arrives as 127.0.0.1, so the console, the customer endpoints
  // and the tests all drew from a single 20-request budget, and the console
  // locked itself out after about seven searches.
  //
  // Reads are keyed on the operator email (an IP changes between networks, and a
  // shared office would pool several operators into one budget); writes get their
  // own, much tighter bucket. Order matters: the read limiter runs first, and the
  // write limiter needs the `adminEmail` identity that adminRoute sets.

// ---------------------------------------------------------------------------
// Admin namespace dispatch
//
// The active namespace is ADMIN_BASE_PATH (default /admin in development; an
// explicit, valid value is required in production). A single dispatcher runs
// for every request so that storefront paths such as product slugs are never
// stolen by an admin mount, legacy admin entry points (/admin, /admin-v2,
// /auth) return a generic 404, and only the active namespace reaches the admin
// surface. No DB/KV work happens here for public requests.
//
// The admin router is invoked by the dispatcher (not mounted with app.route,
// which would steal arbitrary single-segment paths such as product slugs).
app.use("*", adminNamespaceDispatcher);

const ADMIN_PAGE_PATHS = new Set(["/users", "/users/", "/devices", "/devices/", "/sessions", "/sessions/"]);

async function adminNamespaceDispatcher(c: Context<{ Bindings: Env }>, next: Next) {
  const path = c.req.path;
  const active = adminBasePath({
    ENVIRONMENT: c.env.ENVIRONMENT,
    ADMIN_BASE_PATH: c.env.ADMIN_BASE_PATH,
  });

  if (active !== null && (path === active || path.startsWith(active + "/"))) {
    const rest = path === active ? "/" : path.slice(active.length);
    const url = "http://localhost" + rest + new URL(c.req.url).search;
    const raw = c.req.raw;
    const method = raw.method;
    // The sub-requests below are rebuilt on http://localhost, so the real public origin is passed on in
    // an internal header. Any client-sent copy is dropped first: it can never be forged from outside.
    const fwdHeaders = new Headers(raw.headers);
    fwdHeaders.delete(PUBLIC_ORIGIN_HEADER);
    fwdHeaders.set(PUBLIC_ORIGIN_HEADER, new URL(c.req.url).origin);
    const init: RequestInit & { duplex?: "half" } = {
      method,
      headers: fwdHeaders,
      duplex: "half",
    };
    if (method !== "GET" && method !== "HEAD") {
      init.body = raw.body;
    }
    const subReq = new Request(url, init);

    // Admin rate limiting (read + write) runs only for the admin namespace,
    // never for storefront traffic.
    const readResponse = await adminRateLimit(c, async () => {});
    if (readResponse) return readResponse;

    if (
      c.req.method !== "GET" &&
      c.req.method !== "HEAD" &&
      c.req.method !== "OPTIONS"
    ) {
      const writeResponse = await adminWriteRateLimit(c, async () => {});
      if (writeResponse) return writeResponse;
    }

    if (rest === "/auth" || rest.startsWith("/auth/")) {
      const authRest = rest === "/auth" ? "/" : rest.slice("/auth".length);
      return adminAuthRoute.request(authRest, init, c.env);
    }
    if (rest === "/admin-v2" || rest.startsWith("/admin-v2/")) {
      const adminV2Rest = rest === "/admin-v2" ? "/" : rest.slice("/admin-v2".length);
      const adminUrl = "http://localhost" + adminV2Rest + new URL(c.req.url).search;
      return adminAuthAdminRoute.fetch(new Request(adminUrl, init), c.env);
    }
    if (adminAuthEnabled(c.env as never) && (rest === "/" || rest === "")) {
      // Console root: an expired/missing session must redirect to sign-in,
      // never render a raw 401 as the user-facing experience.
      const sid = getSidToken(c as never);
      if (sid) {
        const session = await loadSession(c as never);
        if (session) {   // any signed-in operator: the console shows each role only the sections it holds
          const base = active;
          return c.html(withImageBase(rewriteAdminHtml(ADMIN_CONSOLE_HTML, base), c.env.IMAGE_DELIVERY_BASE), 200);
        }
      }
      return c.redirect(`${active}/sign-in/`, 302);
    }
    // The admin PAGES (users / devices / sessions): a browser navigating there without a valid session is sent to
    // sign-in (and brought back afterwards), not shown a raw 401 body. With a valid session nothing changes: the
    // page's own role check still decides (a staff session gets the page's 403, never a redirect loop).
    if (adminAuthEnabled(c.env as never) && c.req.method === "GET" && ADMIN_PAGE_PATHS.has(rest)) {
      let ok = false;
      if (getSidToken(c as never)) {
        try { ok = !!(await loadSession(c as never)); } catch { ok = false; }
      }
      if (!ok) return c.redirect(`${active}/sign-in/?next=${encodeURIComponent(active + (rest.endsWith("/") ? rest : rest + "/"))}`, 302);
    }
    // Do NOT gate any /admin/* path on a v2 session here. V1's PUBLIC_PATHS
    // exemption (sign-in page + assets) lives in adminRoute.use("*") and must
    // run for every path under the active namespace — including /admin/sign-in/
    // and /admin/assets/*. A stale, expired, malformed or revoked __Host-sid
    // cookie must never block a public route before V1's exemption is checked.
    return adminRoute.fetch(subReq, c.env);
  }

  if (isLegacyAdminPath(path)) return c.text("Not found", 404);
  return next();
}


// The storefront: serves the generated root HTML (ETag revalidation + strict
// CSP) and the content-hashed JS (immutable cache). Registered last so every
// API and admin route above wins its own path first; anything else falls
// through to mountStatic (local dev) or 404 (Worker).
// The homepage: its own pre-rendered page (a catalogue of the published products), not a copy of any product page. It is a
// build-time string with its own CSP, so there is no snapshot read, no order API and no Turnstile here. The old behaviour (the
// flagship's page served at "/") is gone; /glow-serum/ and every other /:slug/ page is untouched and served below.
app.get("/", homeHandler({ html: site.HOME_HTML, etag: site.HOME_ETAG, csp: site.HOME_CSP }));
app.get(site.HOME_JS_PATH, homeAssetHandler({ body: site.HOME_JS, etag: site.HOME_JS_ETAG }));

// Root-level product pages: /:slug serves the prerendered snapshot captured at
// build time. No database read happens here — every page is pre-rendered into
// site.PRODUCTS by scripts/build-site.mjs and served from memory with ETag
// revalidation. Registered last so all API, admin, auth, health and media
// routes are matched first; anything not in PRODUCTS is a 404.
//
// Reserved routes (/health, /admin/*, /auth/*, /page-data/*, /published/*,
// /create-order, etc.) are mounted above and therefore never reach these
// handlers or the /:slug catch-all below.

// Customer JavaScript bundle — content-hashed, immutable cache.
app.get(site.APP_JS_PATH, (c) => {
  const immutable = /\.[a-f0-9]{8}\.min\.js$/.test(site.APP_JS_PATH);
  return c.body(site.APP_JS, 200, {
    "Content-Type": "application/javascript; charset=utf-8",
    ...(immutable ? { "Cache-Control": "public, max-age=31536000, immutable" } : { "Cache-Control": "no-cache" }),
  });
});

// The bot check's own script (fetched at the first selection in the order form). Normally a static asset; this is the fallback.
if (site.CHECK_JS_PATH) {
  app.get(site.CHECK_JS_PATH, (c) => c.body(site.CHECK_JS, 200, {
    "Content-Type": "application/javascript; charset=utf-8",
    "Cache-Control": "public, max-age=31536000, immutable",
  }));
}

// The lazy effect chunks (scripts and stylesheets): same arrangement (static assets normally; this is the fallback).
for (const [path, body] of Object.entries(site.FX_FILES as Record<string, string>)) {
  app.get(path, (c) => c.body(body, 200, {
    "Content-Type": path.endsWith(".css") ? "text/css; charset=utf-8" : "application/javascript; charset=utf-8",
    "Cache-Control": "public, max-age=31536000, immutable",
  }));
}

// Order confirmation page — served by the Worker in production (no Pages). The HTML is the
// BUILT dodumodu_site/thank-you.html (scripts/build-site.mjs writes it into generated/site.ts),
// so there is no second hand-maintained copy to drift from the source page.
// "/thank-you" is the address customers are sent to (it is what Workers Static Assets serves without a redirect); "/thank-you.html" is
// the older one, kept working for links already out there. Both are the same page.
const thankYou = (c: Context<{ Bindings: Env }>) => c.html(site.THANK_YOU_HTML, 200, { "Cache-Control": "no-cache" });
app.get("/thank-you.html", thankYou);
app.get("/thank-you", thankYou);

// robots.txt — cacheable, sitemap URL filled from SITE_URL.
app.get("/robots.txt", (c) => c.text(robotsTxt(c.env.SITE_URL), 200, {
  "Content-Type": "text/plain; charset=utf-8",
  "Cache-Control": "public, max-age=3600",
}));

// sitemap.xml — lists flagship and every published product route.
app.get("/sitemap.xml", async (c) => {
  const products = Object.fromEntries((await liveSlugs(c.env)).map((slug) => [slug, true])) as Record<string, unknown>;
  return c.text(sitemapXml(c.env.SITE_URL, products), 200, {
    "Content-Type": "application/xml; charset=utf-8",
    "Cache-Control": "public, max-age=3600",
  });
});

// Public media from R2 — safe key derivation, 404 on traversal/missing objects.
function mediaKeyFromPath(pathname: string): string | null {
  if (!pathname.startsWith("/media/")) return null;
  let key = pathname.slice("/media/".length);
  try {
    key = decodeURIComponent(key);
  } catch {
    return null;
  }
  if (!key || key.includes("\0") || key.includes("\\") || key.startsWith("/") || /^[a-zA-Z]:/.test(key)) return null;
  if (key.includes("..")) return null;
  return key;
}

// Uploaded photos have a unique name per upload (timestamp + uuid), so a given key never changes: cache it for a year,
// in the browser and (on a custom domain, where the Cache API exists) at Cloudflare's edge, so a repeat view costs no
// Worker run and no R2 read. Anything outside the uploads prefix keeps a short cache, because its name can be reused.
const MEDIA_IMMUTABLE = "public, max-age=31536000, immutable";
const MEDIA_SHORT = "public, max-age=3600";

app.get("/media/*", async (c) => {
  const key = mediaKeyFromPath(c.req.path);
  if (!key) return c.text("Not found", 404);

  const edge = typeof caches !== "undefined" ? (caches as unknown as { default?: Cache }).default : undefined;
  const cacheKey = new Request(c.req.url, { method: "GET" });
  if (edge) {
    const hit = await edge.match(cacheKey).catch(() => undefined);
    if (hit) return hit;
  }

  const object = await c.env.MEDIA_BUCKET.get(key);
  if (!object) return c.text("Not found", 404);
  const headers = new Headers();
  if (object.httpMetadata?.contentType) headers.set("Content-Type", object.httpMetadata.contentType);
  headers.set("Cache-Control", object.httpMetadata?.cacheControl
    ?? (key.startsWith(`${c.env.IMAGE_KEY_PREFIX ?? "uploads"}/`) ? MEDIA_IMMUTABLE : MEDIA_SHORT));
  if (object.httpEtag) headers.set("ETag", object.httpEtag);
  const response = new Response(object.body, { status: 200, headers });
  if (edge) c.executionCtx?.waitUntil(edge.put(cacheKey, response.clone()).catch(() => undefined));
  return response;
});

// Served at BOTH /slug and /slug/ (see routes/productPage.ts).
// PRODUCTS is emitted by scripts/build-site.mjs as a JSON string, so it is parsed per request.
app.get("/rc/:slug/:file", richCopyHandler(livePage)); // styling of formatted copy below the first screen
const productPage = productPageHandler(livePage);
app.get("/:slug", productPage);
app.get("/:slug/", productPage);