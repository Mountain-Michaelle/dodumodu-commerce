"""Read-only: where do the bytes of a live page go, and what would the safe trims save (compressed, as the browser downloads it)?
   python3 scripts/html-report.py --url https://your.site --path /<slug>/"""
import argparse, gzip, re, urllib.request, zlib
ap = argparse.ArgumentParser(); ap.add_argument("--url", required=True); ap.add_argument("--path", default="/"); a = ap.parse_args()
h = urllib.request.urlopen(urllib.request.Request(a.url.rstrip("/") + a.path, headers={"User-Agent": "Mozilla/5.0 Chrome/120", "Accept-Encoding": "identity"}), timeout=30).read().decode("utf8", "replace")
gz = lambda s: len(gzip.compress(s.encode(), 9))
try:
    import brotli; br = lambda s: len(brotli.compress(s.encode(), quality=11))
except Exception: br = lambda s: -1
print(f"page {len(h):,} B raw, {gz(h):,} B gzip, {br(h):,} B brotli")
def part(name, pat):
    ms = re.findall(pat, h, re.S); body = "".join(ms); print(f"  {name:22} n={len(ms):3} raw={len(body):7,} gzip~{gz(body):6,}")
part("inline <style>", r"<style[^>]*>.*?</style>")
part("app bundle text", r'<script id="app-src"[^>]*>.*?</script>')
part("other <script>", r"<script(?![^>]*app-src)[^>]*>.*?</script>")
part("svg sprites", r'<svg[^>]*(?:hidden|display:\s*none)[^>]*>.*?</svg>')
part("json-ld", r'<script type="application/ld\+json">.*?</script>')
part("comments", r"<!--.*?-->")
rest = re.sub(r"<style[^>]*>.*?</style>|<script[^>]*>.*?</script>|<svg[^>]*(?:hidden|display:\s*none)[^>]*>.*?</svg>", "", h, flags=re.S)
print(f"  markup left (body text/tags) raw={len(rest):,} gzip~{gz(rest):,}")
body = re.sub(r"<style.*?</style>|<script.*?</script>", "", h[h.find("<body"):], flags=re.S)
tags = re.findall(r"<([a-zA-Z][a-zA-Z0-9-]*)", body); print(f"DOM: {len(tags)} elements in body; options={tags.count('option')}")
# safe trims, applied ONLY outside <script>, <style>, <pre>, <textarea>
keep = re.compile(r"(<script.*?</script>|<style.*?</style>|<pre.*?</pre>|<textarea.*?</textarea>)", re.S)
def squeeze(s):
    out = []
    for i, p in enumerate(keep.split(s)):
        if i % 2: out.append(p); continue
        p = re.sub(r"<!--(?!\[if).*?-->", "", p, flags=re.S)
        p = re.sub(r"\s*\n\s*", "\n", p)                  # a line break plus indentation -> one line break (still one space of whitespace)
        out.append(p)
    return "".join(out)
t1 = squeeze(h); print(f"trim 1 (comments + indentation, whitespace stays): {len(h)-len(t1):,} B raw, gzip {gz(h)-gz(t1):+,} B")
def tight(s):
    out = []
    for i, p in enumerate(keep.split(s)):
        out.append(p if i % 2 else re.sub(r">\s+<", "><", p)); 
    return "".join(out)
t2 = tight(t1); print(f"trim 2 (also remove whitespace BETWEEN tags; can touch inline items): {len(t1)-len(t2):,} B raw, gzip {gz(t1)-gz(t2):+,} B more")
syms = re.findall(r'<symbol id="([^"]+)"', h); used = set(re.findall(r'href="#([^"]+)"', h)) | set(re.findall(r"(icon-[a-z-]+)", "".join(re.findall(r"<script[^>]*>.*?</script>", h, re.S))))
unused = [s for s in syms if s not in used]
t3 = t2
for s in unused: t3 = re.sub(r'<symbol id="%s".*?</symbol>' % re.escape(s), "", t3, flags=re.S)
print(f"unused sprite symbols (not in markup or the script text): {unused}; removing: gzip {gz(t2)-gz(t3):+,} B more")
print(f"ALL safe trims together: gzip {gz(h):,} -> {gz(t3):,} ({100*(gz(t3)-gz(h))/gz(h):+.1f}%); at 1.6 Mbps that is {(gz(h)-gz(t3))*8/1.6e6*1000:.0f} ms")
css = "".join(re.findall(r"<style[^>]*>(.*?)</style>", h, re.S)); sel = re.findall(r"([^{}]+)\{[^{}]*\}", css)
dom = body
unused_rules = 0; ub = 0
for rule in re.finditer(r"([^{}@]+)\{([^{}]*)\}", css):
    first = rule.group(1).strip().split(",")[0]
    m = re.match(r"^[.#]([\w-]+)", first.strip())
    if m and ("class=\"" in dom or True) and not re.search(r"[\"' ]" + re.escape(m.group(1)) + r"[\"' ]", dom + "".join(re.findall(r"<script[^>]*>.*?</script>", h, re.S))):
        unused_rules += 1; ub += len(rule.group(0))
print(f"CSS rules whose first class/id is in neither the markup nor the script: {unused_rules} rules, {ub:,} B raw of {len(css):,} (state-only rules such as errors/modals can be legitimately unused until used)")
