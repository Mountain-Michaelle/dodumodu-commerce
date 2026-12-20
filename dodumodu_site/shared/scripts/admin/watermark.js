// The "dodumo" watermark drawn onto the COPY of an image that is shown only when the image link is opened directly (docs/image-protection.md).
// The storefront never loads that copy, so none of this runs or weighs anything for a visitor: it happens once, in the admin's browser, at upload.

export const WATERMARK_TEXT = "dodumo";
const TWIN_EDGE = 1200;      // the copy is only for people who open the link, so it is capped small
const TWIN_QUALITY = 0.6;

/** Tile size for an image: the label is about a seventh of the short side, set at -30 degrees, and packed so it blankets the picture. */
export function watermarkPlan(width, height) {
  const font = Math.max(16, Math.round(Math.min(width, height) / 7));
  return { font, stepX: Math.round(font * 2.75), stepY: Math.round(font * 1.0), angle: -Math.PI / 6 };
}

/** Draws the repeated label over the whole canvas (translucent white with a faint dark edge, so it reads on light and dark photos alike). */
export function paintWatermark(ctx, width, height) {
  const { font, stepX, stepY, angle } = watermarkPlan(width, height);
  ctx.save();
  ctx.font = `700 ${font}px system-ui, "Segoe UI", Roboto, Arial, sans-serif`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(1, font / 9);
  ctx.fillStyle = "rgba(255,255,255,0.42)";
  ctx.strokeStyle = "rgba(0,0,0,0.28)";
  ctx.translate(width / 2, height / 2);
  ctx.rotate(angle);
  const reach = Math.ceil(Math.hypot(width, height) / 2) + stepX;
  let row = 0;
  for (let y = -reach; y <= reach; y += stepY, row++) {
    const shift = row % 2 ? stepX / 2 : 0;
    for (let x = -reach + shift; x <= reach; x += stepX) {
      ctx.strokeText(WATERMARK_TEXT, x, y);
      ctx.fillText(WATERMARK_TEXT, x, y);
    }
  }
  ctx.restore();
}

/** A small WebP copy of `blob` with the watermark over it, or null when the browser cannot decode or encode it. */
export async function watermarkBlob(blob) {
  const bitmap = await createImageBitmap(blob).catch(() => null);
  if (!bitmap) return null;
  try {
    const scale = Math.min(1, TWIN_EDGE / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, w, h);
    paintWatermark(ctx, w, h);
    const out = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", TWIN_QUALITY));
    return out && out.type === "image/webp" ? out : null;
  } finally {
    bitmap.close();
  }
}
