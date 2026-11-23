"""Builds the optimised brand files from the two source SVGs. Every file is centred, quantised/compressed and kept under 50 KB.
Run:  node tools/render-masters.mjs /tmp/brand-masters && python3 tools/build-brand.py /tmp/brand-masters .
"""
import sys, os, io
from PIL import Image
masters, out = sys.argv[1], sys.argv[2]
LIMIT = 50 * 1024
WHITE = (255, 255, 255)

def trim(img):
    a = img.getchannel("A").point(lambda v: 255 if v > 6 else 0)
    return img.crop(a.getbbox())

def fit_on_canvas(art, w, h, fill, pad_w, pad_h=None):
    """Centre `art` on a w x h canvas, scaled so it fits inside the padded area (pad as fraction of each side)."""
    pad_h = pad_w if pad_h is None else pad_h
    bw, bh = w * (1 - 2 * pad_w), h * (1 - 2 * pad_h)
    s = min(bw / art.width, bh / art.height)
    a = art.resize((max(1, round(art.width * s)), max(1, round(art.height * s))), Image.LANCZOS)
    canvas = Image.new("RGBA", (w, h), fill)
    canvas.alpha_composite(a, ((w - a.width) // 2, (h - a.height) // 2))
    return canvas

def png_best(img):
    """Smallest of: lossless, and a 256-colour palette PNG (alpha kept). 256 entries are visually lossless for this flat-colour art."""
    cands = []
    b = io.BytesIO(); img.save(b, "PNG", optimize=True); cands.append(b.getvalue())
    q = img.quantize(colors=256, method=Image.FASTOCTREE, dither=Image.NONE) if img.mode == "RGBA" else img.convert("RGB").quantize(colors=256, method=Image.MEDIANCUT, dither=Image.NONE)
    b = io.BytesIO(); q.save(b, "PNG", optimize=True); cands.append(b.getvalue())
    return min(cands, key=len)

def jpg_bytes(img):
    rgb = Image.new("RGB", img.size, WHITE); rgb.paste(img, mask=img.getchannel("A")) if img.mode == "RGBA" else rgb.paste(img)
    for q in range(95, 40, -1):
        for sub in (0, 1):  # 4:4:4 keeps orange/navy edges crisp; 4:2:2 only if needed
            b = io.BytesIO(); rgb.save(b, "JPEG", quality=q, optimize=True, progressive=True, subsampling=sub)
            if len(b.getvalue()) <= LIMIT * 0.9: return b.getvalue(), q, sub
    raise SystemExit("jpeg too large")

def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, "wb").write(data)
    assert len(data) <= LIMIT, (path, len(data))
    print(f"{os.path.relpath(path, out):42s} {len(data)/1024:5.1f} KB")

logo = trim(Image.open(f"{masters}/dodumodu-logo-master.png").convert("RGBA"))
mark = trim(Image.open(f"{masters}/dodumodu-icon-mark-master.png").convert("RGBA"))
TRANSPARENT, SOLID = (0, 0, 0, 0), (255, 255, 255, 255)

# 1) Wordmark, for the checkout/brand header, emails, documents. Centred with an even margin; wide shape.
for w in (1200, 600, 300):
    h = round(w * 0.27)
    write(f"{out}/logo/dodumodu-logo-{w}w.png", png_best(fit_on_canvas(logo, w, h, TRANSPARENT, 0.03, 0.08)))   # transparent
    write(f"{out}/logo/dodumodu-logo-{w}w-white.png", png_best(fit_on_canvas(logo, w, h, SOLID, 0.03, 0.08)))   # opaque white
    if w >= 600:
        data, q, sub = jpg_bytes(fit_on_canvas(logo, w, h, SOLID, 0.03, 0.08)); write(f"{out}/logo/dodumodu-logo-{w}w.jpg", data)

# 2) Square icon (the cart-D + leaf ring), art centred inside the circle-safe area (WhatsApp, Facebook, Instagram, Google crop to a circle).
for s in (1024, 640, 512, 192, 96):
    sq = fit_on_canvas(mark, s, s, SOLID, 0.17)
    write(f"{out}/icon/dodumodu-icon-{s}.png", png_best(sq))
    if s >= 192:
        data, q, sub = jpg_bytes(sq); write(f"{out}/icon/dodumodu-icon-{s}.jpg", data)
write(f"{out}/icon/dodumodu-icon-512-transparent.png", png_best(fit_on_canvas(mark, 512, 512, TRANSPARENT, 0.10)))

# 3) The full wordmark centred on a square, for places that insist on a square (WhatsApp Business cover/catalogue, marketplaces).
for s in (1024, 640):
    sq = fit_on_canvas(logo, s, s, SOLID, 0.08)
    write(f"{out}/icon/dodumodu-wordmark-square-{s}.png", png_best(sq))
    data, q, sub = jpg_bytes(sq); write(f"{out}/icon/dodumodu-wordmark-square-{s}.jpg", data)
