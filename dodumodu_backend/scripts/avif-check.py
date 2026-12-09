"""Would AVIF be smaller than the WebP the storefront serves now, at the SAME visual quality? Read-only: downloads the photos a live page
uses, re-encodes each as AVIF at the lowest quality whose SSIM is at least the WebP's, and prints sizes and the transfer time saved.
   python3 scripts/avif-check.py --url https://your.site --path /        (needs: pip install pillow numpy scikit-image)"""
import argparse, io, re, sys, urllib.request
import numpy as np
from PIL import Image
from skimage.metrics import structural_similarity as ssim

ap = argparse.ArgumentParser(); ap.add_argument("--url", required=True); ap.add_argument("--path", default="/"); a = ap.parse_args()
get = lambda u: urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0 Chrome/120", "Accept": "image/webp,*/*"}), timeout=30).read()
html = get(a.url.rstrip("/") + a.path).decode("utf8", "replace")
urls = list(dict.fromkeys(re.findall(r'(?:data-src|src)="([^"]*?/media/[^"]+)"', html)))
print(f"{len(urls)} photo(s) on {a.path}")
tw = ta = 0
for u in urls:
    full = u if u.startswith("http") else a.url.rstrip("/") + u
    try: raw = get(full)
    except Exception as e: print("skip", u[-50:], e); continue
    im = Image.open(io.BytesIO(raw)); fmt = im.format
    rgb = im.convert("RGB"); ref = np.asarray(rgb)
    import io as _io  # yardstick: AVIF must reproduce the served pixels at least as faithfully as a WebP q75 re-encode of them would
    b = _io.BytesIO(); rgb.save(b, "WEBP", quality=75, method=4); yard = np.asarray(Image.open(_io.BytesIO(b.getvalue())).convert("RGB")); sw = ssim(ref, yard, channel_axis=2)
    best = None
    for q in range(30, 91, 2):
        b2 = _io.BytesIO(); rgb.save(b2, "AVIF", quality=q, speed=4); sa = ssim(ref, np.asarray(Image.open(_io.BytesIO(b2.getvalue())).convert("RGB")), channel_axis=2)
        if sa >= sw: best = (q, b2.getvalue(), sa); break
    if not best: print("no AVIF quality matched", u[-50:]); continue
    saved = len(raw) - len(best[1]); tw += len(raw); ta += min(len(best[1]), len(raw))
    print(f"{u.split('/')[-1][:34]:34} {fmt} {im.width}x{im.height} served {len(raw)/1024:6.1f}KB | avif q{best[0]} {len(best[1])/1024:6.1f}KB ({100*(len(best[1])-len(raw))/len(raw):+.0f}%) | saves {saved/1024:5.1f}KB = {saved*8/1.6e6*1000:4.0f} ms on slow 4G, {saved*8/0.4e6*1000:4.0f} ms on 3G")
if tw: print(f"\nTOTAL served {tw/1024:.0f}KB -> avif {ta/1024:.0f}KB ({100*(ta-tw)/tw:+.0f}%)")
