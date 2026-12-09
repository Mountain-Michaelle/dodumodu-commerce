import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
// @ts-expect-error plain .mjs
import { avifProblems } from "../../scripts/avif-verify.mjs";

let server: http.Server, base = "";
before(async () => {
  server = http.createServer((q, r) => {
    if (q.url === "/media/ok.avif") return r.writeHead(200, { "content-type": "image/avif" }).end("x");
    if (q.url === "/media/wrongtype.avif") return r.writeHead(200, { "content-type": "text/html" }).end("x");
    r.writeHead(404).end();
  });
  await new Promise<void>((res) => server.listen(0, res));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(() => server.close());
const page = (urls: string, robots = "noindex, follow") => `<meta name="robots" content="${robots}"><picture><source type="image/avif" srcset="${urls}"><img src="/media/a.webp"></picture>`;

test("verify: a page that names AVIFs which are served as image/avif is fine", async () => {
  assert.deepEqual(await avifProblems(base, "/x/avif/", page("/media/ok.avif 320w"), { expectAvif: true, variant: true }), []);
});
test("verify: an AVIF that 404s or is served with the wrong type is reported", async () => {
  assert.match((await avifProblems(base, "/x/", page("/media/missing.avif 320w"), { expectAvif: true, variant: false }))[0], /not served as image\/avif \(HTTP 404/);
  assert.match((await avifProblems(base, "/x/", page("/media/wrongtype.avif 320w"), { expectAvif: true, variant: false }))[0], /text\/html/);
});
test("verify: the AVIF copy must be noindex; a page that should have AVIF but has none is reported; a control page must have none", async () => {
  assert.match((await avifProblems(base, "/x/avif/", page("/media/ok.avif 320w", "index, follow"), { expectAvif: true, variant: true }))[0], /not marked noindex/);
  assert.match((await avifProblems(base, "/x/", "<html></html>", { expectAvif: true, variant: false }))[0], /no AVIF <source>/);
  assert.match((await avifProblems(base, "/x/", page("/media/ok.avif 320w"), { expectAvif: false, variant: false }))[0], /does not put them on this page/);
  assert.deepEqual(await avifProblems(base, "/x/", "<html></html>", { expectAvif: false, variant: false }), []);
});
