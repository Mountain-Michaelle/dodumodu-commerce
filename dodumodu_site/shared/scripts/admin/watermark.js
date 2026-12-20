// The "dodumo stores" watermark drawn onto the COPY of an image that is shown only when the image link is opened directly (docs/image-protection.md).
// The storefront never loads that copy, so none of this runs or weighs anything for a visitor: it happens once, in the admin's browser, at upload.

export const WATERMARK_TEXT = "dodumo stores";
const TWIN_EDGE = 1200;          // the copy is only for people who open the link, so it is capped small
const TWIN_MAX_BYTES = 450 * 1024; // the server refuses anything over 600 KB; a noisy photo is re-encoded smaller until it fits
const TWIN_QUALITIES = [0.6, 0.45, 0.3];

/**
 * Layout for an image. The label is about a ninth of the short side (never under 12 px), set at 30 degrees and packed so it blankets the picture.
 * Rows alternate between reading forward and upside-down (backward), so flipping or rotating a saved copy still leaves it readable, and a
 * clone-stamp has to cope with two directions.
 */
export function watermarkPlan(width, height) {
  const font = Math.max(12, Math.round(Math.min(width, height) / 9));
  return { font, stepY: Math.max(8, Math.round(font * 0.92)), gap: Math.round(font * 1.0), angle: -Math.PI / 6 };
}

/** Draws the repeated label over the whole canvas (translucent white with a faint dark edge, so it reads on light and dark photos alike). */
export function paintWatermark(ctx, width, height) {
  const { font, stepY, gap, angle } = watermarkPlan(width, height);
  ctx.save();
  ctx.font = `700 ${font}px system-ui, "Segoe UI", Roboto, Arial, sans-serif`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(1, font / 9);
  ctx.fillStyle = "rgba(255,255,255,0.42)";
  ctx.strokeStyle = "rgba(0,0,0,0.28)";
  // Measured, not guessed: the step follows the real width of the label in the browser's own font, so a long name never overlaps itself.
  const stepX = Math.round(ctx.measureText(WATERMARK_TEXT).width + gap);
  ctx.translate(width / 2, height / 2);
  ctx.rotate(angle);
  const reach = Math.ceil(Math.hypot(width, height) / 2) + stepX;
  let row = 0;
  for (let y = -reach; y <= reach; y += stepY, row++) {
    const backward = row % 2 === 1;
    const shift = backward ? stepX / 2 : 0;
    for (let x = -reach + shift; x <= reach; x += stepX) {
      ctx.save();
      ctx.translate(x, y);
      if (backward) ctx.rotate(Math.PI);
      ctx.strokeText(WATERMARK_TEXT, 0, 0);
      ctx.fillText(WATERMARK_TEXT, 0, 0);
      ctx.restore();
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
    let out = null;
    for (const q of TWIN_QUALITIES) {
      out = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", q));
      if (!out || out.type !== "image/webp") return null;
      if (out.size <= TWIN_MAX_BYTES) break;
    }
    return out.size <= TWIN_MAX_BYTES ? out : null;
  } finally {
    bitmap.close();
  }
}
