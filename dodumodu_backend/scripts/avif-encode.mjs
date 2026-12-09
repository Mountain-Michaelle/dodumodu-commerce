// Build-time AVIF twins of the photos the pages use. For each shipped WebP/JPEG/PNG, `<name>.avif` is written next to it only when it is
// really smaller (default: at least 10%). Photos where AVIF is not smaller (small or already-flat images) keep their WebP alone.
// Failure is never fatal: no sharp, or one image that will not encode, simply means no twin for it, and the page is left as it is.
//
//   IMAGE_AVIF_QUALITY      1-100, default 62   (measured on the real photos: matches a WebP q75 re-encode on SSIM)
//   IMAGE_AVIF_MIN_SAVING   percent, default 10 (a twin must be at least this much smaller than the file it twins)
//   IMAGE_AVIF_EFFORT       0-9, default 4      (higher = smaller and slower to build; decode speed is unaffected)

const intEnv = (name, def, lo, hi) => {
  const raw = (process.env[name] ?? '').trim()
  if (raw === '') return def
  const n = Number(raw)
  if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${name} must be a whole number from ${lo} to ${hi} (got "${raw.slice(0, 12)}")`)
  return n
}

/** @param {Map<string, Buffer>} mediaFiles  "media/<key>" -> bytes; AVIF twins are ADDED to it. @returns {{ files: Set<string>, tried: number, kept: number, bytesWebp: number, bytesAvif: number }} */
export async function addAvifTwins(mediaFiles) {
  const quality = intEnv('IMAGE_AVIF_QUALITY', 62, 1, 100)
  const minSaving = intEnv('IMAGE_AVIF_MIN_SAVING', 10, 0, 90)
  const effort = intEnv('IMAGE_AVIF_EFFORT', 4, 0, 9)
  const result = { files: new Set(), tried: 0, kept: 0, bytesWebp: 0, bytesAvif: 0 }
  let sharp
  try { sharp = (await import('sharp')).default } catch { console.warn('  avif: sharp is not installed; no AVIF twins this build (pages stay WebP)'); return result }
  for (const [file, bytes] of [...mediaFiles]) {
    if (!/\.(webp|jpe?g|png)$/i.test(file)) continue
    result.tried += 1
    try {
      const avif = await sharp(bytes).avif({ quality, effort }).toBuffer()
      if (avif.length > bytes.length * (1 - minSaving / 100)) continue
      const twin = file.replace(/\.(webp|jpe?g|png)$/i, '.avif')
      if (mediaFiles.has(twin)) continue
      mediaFiles.set(twin, avif)
      result.files.add('/' + twin)
      result.kept += 1
      result.bytesWebp += bytes.length
      result.bytesAvif += avif.length
    } catch (err) { console.warn(`  avif: ${file.slice(-40)} not encoded (${String(err?.message ?? err).slice(0, 80)})`) }
  }
  return result
}
