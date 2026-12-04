# Storefront performance: how it is measured, what was measured, what is not known

## Tools (in `dodumodu_backend/scripts/`)
- `perf-measure.mjs` loads one published product page in real Chromium, cold cache, network and CPU throttled over the DevTools protocol (4G mid phone: 1.6 Mbps, 150 ms, CPU 4x; slow 3G low-end phone: 400 kbps, 400 ms, CPU 6x), gzip like production. Reports FCP, LCP, form-ready time, load, bytes, script time (medians).
- `perf-failures.mjs` runs 12 failure scenarios on the same throttles (script dropped or stalled, every image dropped, page-data 500 or hanging, order request reset, server 503, triple tap, server unreachable at tap then back, 20x CPU with a 32 MB JS heap cap). Faults are injected at the server so the throttle applies. A run passes only if the assertion holds and the page threw no uncaught error.
- Both need `npm run build` in `dodumodu_site`. `perf-lib.mjs` is the shared page assembly. Test photos are synthetic (noise-textured), so absolute byte counts differ from real product photos; compare before/after only.

## Findings (2026-12-03)
| Case | LCP 4G | LCP slow 3G | Bytes |
|---|---|---|---|
| Before (gallery quality 75, widths 320/640/960) | 1560 ms | 5840 ms | 285 KB |
| Quality 68 (measured bound; 70 is shipped) | 1408 ms (-9.7%) | 5296 ms (-9.3%) | 264 KB |
| Hero file 768 px instead of 960 at q68 (NOT shipped) | 1076 ms (-31%) | 4396 ms (-25%) | 248 KB |

- The first product photo is built with the **gallery** widths and **gallery** quality, not the hero ones. A 360 px phone at 2x needs ~720 px and so downloads the 960 file. A ~768 candidate is the biggest remaining lever, but derivatives only exist for the widths that were uploaded, so changing the list 404s every existing image until it is re-uploaded. Do it only with a re-upload step.
- Quality 75 to 70 (`DEFAULT_QUALITY.gallery`, `DEFAULT_IMAGE_QUALITY.gallery`) applies to images uploaded from now on. Existing derivatives do not change.
- Startup script work is ~31 ms at 4x CPU and ~69 ms at 6x, under 3% of time-to-ready. Deferring init stages would add risk for no measurable gain, so it was not done.
- Form-ready time is bound by HTML + script download, not by script execution.

## Smart Placement
`[placement] mode = "smart"` is unchanged. Whether it helps or hurts page serving cannot be measured from this sandbox (no Cloudflare access, and the harness serves locally). On a custom domain, compare the `cf-placement` response header and TTFB of a baked page with placement on and off before changing it. Order endpoints talk to Neon and benefit from it.
