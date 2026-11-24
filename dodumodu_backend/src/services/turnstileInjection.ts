/**
 * The bot-check widget must be on every storefront page that can take an order, whichever build produced the page.
 *
 * The server refuses an order that carries no Turnstile token (when TURNSTILE_SECRET_KEY is set). The page only asks for
 * a token if it was built with TURNSTILE_SITE_KEY, and its CSP only allows Cloudflare's challenge origin in that case.
 * A page from a build that did not have the key (a Cloudflare git build, a missing repository Variable) therefore
 * rejected every customer. The site key is public, so the Worker supplies it at request time instead: it is set once as
 * a Worker variable and applies to every page, baked or rendered from the database.
 */
const CHALLENGES = "https://challenges.cloudflare.com";
const EMPTY_WIDGET = 'id="cf-turnstile" data-sitekey=""';
// A connection warm-up (DNS + TLS) for the one origin the bot check uses, so api.js and its frame start without paying for it
// after the customer's first tap. It opens a connection and downloads nothing; it is present only on a page whose bot check is
// on, once, and the CSP already allows this origin (script-src/frame-src above), so nothing is broadened. It does not make the
// check instant: that depends on the network and on Cloudflare's challenge. No `crossorigin`: the script and the frame are
// fetched without CORS, and a CORS preconnect would warm a connection they do not use.
const PRECONNECT = `<link rel="preconnect" href="${CHALLENGES}">`;

function withPreconnect(html: string): string {
  if (html.includes(PRECONNECT)) return html;
  const withHead = html.replace(/<head[^>]*>/i, (m) => `${m}${PRECONNECT}`);
  return withHead;
}

export function injectTurnstile(html: string, siteKey: string | undefined): { html: string; injected: boolean } {
  const key = (siteKey ?? "").trim();
  // Turnstile keys are short alphanumeric strings; anything else is a misconfiguration, never markup.
  if (!/^[0-9A-Za-z_-]{6,80}$/.test(key)) return { html, injected: false };
  // A page built WITH the key already has its widget and CSP; it only needs the connection hint (when its CSP allows the origin).
  if (!html.includes(EMPTY_WIDGET)) {
    const baked = /id="cf-turnstile" data-sitekey="[^"]+"/.test(html) && html.includes(`script-src`) && html.includes(CHALLENGES);
    return baked ? { html: withPreconnect(html), injected: false } : { html, injected: false };
  }

  let out = html.replace(EMPTY_WIDGET, `id="cf-turnstile" data-sitekey="${key}"`);
  out = out.replace(/(<meta http-equiv="Content-Security-Policy" content=")([^"]*)(")/, (_m, open: string, csp: string, close: string) => {
    let next = csp;
    if (!next.includes(CHALLENGES)) {
      next = next.replace("script-src ", `script-src ${CHALLENGES} `);
      next = /frame-src /.test(next)
        ? next.replace("frame-src ", `frame-src ${CHALLENGES} `)
        : next.replace("; base-uri", `; frame-src ${CHALLENGES}; base-uri`);
    }
    return open + next + close;
  });
  return { html: withPreconnect(out), injected: true };
}

/**
 * The product has the bot check switched off: whatever key the build baked in is blanked, so the page asks for no
 * challenge at all (the page script treats an empty key as "no challenge in this build"). The CSP is left as it is:
 * allowing an origin nothing loads from costs nothing. The connection hint, which would warm a connection nothing uses, is removed.
 */
export function stripTurnstile(html: string): { html: string; stripped: boolean } {
  const out = html.replace(/id="cf-turnstile" data-sitekey="[^"]+"/, 'id="cf-turnstile" data-sitekey=""').split(PRECONNECT).join("");
  return { html: out, stripped: out !== html };
}
