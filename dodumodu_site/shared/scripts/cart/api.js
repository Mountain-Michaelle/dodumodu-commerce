// The cart's three server calls. The address comes from the page (<meta name="dm-api">), empty meaning "same address as the page".
const meta = (n) => { const m = document.querySelector('meta[name="' + n + '"]'); return m ? m.getAttribute("content") || "" : ""; };
export const apiBase = () => meta("dm-api").replace(/\/+$/, "");
export const imageConfig = () => ({ deliveryBase: meta("dm-img-base") || "/media", mode: meta("dm-img-mode") || "transform" });

async function call(path, init) {
  let res;
  try { res = await fetch(apiBase() + path, Object.assign({ headers: { "Content-Type": "application/json" }, credentials: "omit" }, init)); }
  catch (e) { return { ok: false, status: 0, data: { error: "network", message: "No connection. Check your network and try again." } }; }
  let data = null;
  try { data = await res.json(); } catch (e) { /* not JSON */ }
  return { ok: res.ok, status: res.status, data: data || {} };
}
const toItems = (lines) => lines.map((l) => ({ slug: l.slug, quantity: l.qty, packageId: l.pkg || undefined }));

export const quote = (lines) => call("/api/cart/quote", { method: "POST", body: JSON.stringify({ items: toItems(lines) }) });
export const checkout = (lines, form) => call("/api/cart/checkout", { method: "POST", body: JSON.stringify(Object.assign({ items: toItems(lines) }, form)) });
export const status = (reference) => call("/api/cart/status/" + encodeURIComponent(reference), { method: "GET" });
