/**
 * The optional human check (Cloudflare Turnstile) must be on every storefront page that can take an order, whichever build produced
 * the page.
 *
 * What the check is for: the browser MAY obtain a token while the customer fills the form. An order is accepted with or without it
 * and the customer is never made to wait for it. The server records what it knows: no token is stored as "missing", a supplied
 * token is verified server-side (Siteverify) in the background and recorded as verified or failed. Nothing here makes a token a
 * checkout prerequisite.
 *
 * Why the Worker injects the key: the page only asks for a token if it was built with TURNSTILE_SITE_KEY, and its CSP only allows
 * Cloudflare's challenge origin in that case. A page from a build that did not have the key (a Cloudflare git build, a missing
 * repository Variable) would silently never run the check. The site key is public, so the Worker supplies it at request time
 * instead: it is set once as a Worker variable and applies to every page, baked or rendered from the database.
 */
const CHALLENGES = "https://challenges.cloudflare.com";
const EMPTY_WIDGET = 'id="cf-turnstile" data-sitekey=""';
// A connection warm-up (DNS + TLS) for the one origin the check uses, so api.js and its frame start without paying for it after the
// customer's first tap. It opens a connection and downloads nothing. It is added only to a page whose check is on AND whose CSP
// already lets BOTH the script and the frame load from this origin; it is never added twice and is removed when the check is off.
// It does not make the check instant: that depends on the network and on Cloudflare's challenge. No `crossorigin`: the script and
// the frame are fetched without CORS, and a CORS preconnect would warm a connection they do not use.
const PRECONNECT = `<link rel="preconnect" href="${CHALLENGES}">`;
const CSP_META = /(<meta http-equiv="Content-Security-Policy" content=")([^"]*)(")/;

/** The CSP as the browser reads it (the attribute is HTML-escaped: &#39; is a quote and contains a ';'). */
const decode = (csp: string) => csp.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

/** Whether ONE directive lists the challenge origin. A directive that is absent allows nothing here (no fallback is assumed). */
function directiveAllows(csp: string, name: string): boolean {
  for (const part of decode(csp).split(";")) {
    const [directive, ...sources] = part.trim().split(/\s+/);
    if (directive === name) return sources.includes(CHALLENGES);
  }
  return false;
}

/** True when the page's CSP lets both the script (script-src) and the frame (frame-src) load from Cloudflare's challenge origin. */
function cspPermitsCheck(html: string): boolean {
  const csp = html.match(CSP_META)?.[2];
  return csp !== undefined && directiveAllows(csp, "script-src") && directiveAllows(csp, "frame-src");
}

function withPreconnect(html: string): string {
  if (html.includes(PRECONNECT) || !cspPermitsCheck(html)) return html;
  return html.replace(/<head[^>]*>/i, (m) => `${m}${PRECONNECT}`);
}

const withoutPreconnect = (html: string) => html.split(PRECONNECT).join("");

/** Adds the challenge origin to script-src and frame-src, each on its own merits, and to nothing else. */
function allowChallenges(csp: string): string {
  let next = csp;
  if (!directiveAllows(next, "script-src")) next = next.replace("script-src ", `script-src ${CHALLENGES} `);
  if (!directiveAllows(next, "frame-src")) {
    if (/frame-src /.test(next)) next = next.replace("frame-src ", `frame-src ${CHALLENGES} `);
    else if (next.includes("; base-uri")) next = next.replace("; base-uri", `; frame-src ${CHALLENGES}; base-uri`);
    else next = `${next}; frame-src ${CHALLENGES}`;
  }
  return next;
}

export function injectTurnstile(html: string, siteKey: string | undefined): { html: string; injected: boolean } {
  const key = (siteKey ?? "").trim();
  const keyed = /^[0-9A-Za-z_-]{6,80}$/.test(key);
  if (!html.includes(EMPTY_WIDGET)) {
    // Built WITH a key: the widget and its CSP are already there. Only the connection hint is added, if the CSP allows it.
    const baked = /id="cf-turnstile" data-sitekey="[^"]+"/.test(html);
    return { html: baked && keyed ? withPreconnect(html) : html, injected: false };
  }
  // The widget is empty. Without a usable key nothing is injected, and a stale hint (from a build that had a key) goes.
  // Turnstile keys are short alphanumeric strings; anything else is a misconfiguration, never markup.
  if (!keyed) return { html: withoutPreconnect(html), injected: false };

  let out = html.replace(EMPTY_WIDGET, `id="cf-turnstile" data-sitekey="${key}"`);
  out = out.replace(CSP_META, (_m, open: string, csp: string, close: string) => open + allowChallenges(csp) + close);
  return { html: withPreconnect(out), injected: true };
}

/**
 * The product has the bot check switched off: whatever key the build baked in is blanked, so the page asks for no challenge at
 * all (the page script treats an empty key as "no challenge in this build"), and the connection hint goes with it. The CSP is left
 * as it is: allowing an origin nothing loads from costs nothing.
 */
export function stripTurnstile(html: string): { html: string; stripped: boolean } {
  const out = withoutPreconnect(html.replace(/id="cf-turnstile" data-sitekey="[^"]+"/, 'id="cf-turnstile" data-sitekey=""'));
  return { html: out, stripped: out !== html };
}
