import { contentHashOf } from "./publishRef";
import { test } from "node:test";
import assert from "node:assert/strict";
import { SeoBlockedError, publishService } from "./publishService";
import { productsRepo } from "../data/productsRepo";
import { productPagesRepo } from "../data/productPagesRepo";
import { testimonialsRepo } from "../data/testimonialsRepo";
import { discountTiersRepo } from "../data/discountTiersRepo";
import { paymentRulesRepo } from "../data/paymentRulesRepo";
import { publishesRepo } from "../data/publishesRepo";
import { siteBuildsRepo } from "../data/siteBuildsRepo";
import { PUBLISH_REF_PATTERN } from "./publishRef";
import type { Env } from "../env";

/* A publish is successful the moment the immutable snapshot exists; deploying is a separate fact.
   What these tests pin down:
     * a publish id is minted ONLY when the content changed - publishing twice, or retrying, never mints another;
     * a retry is a new BUILD against the SAME publish ref;
     * every dispatch failure - an unreachable GitHub, a rejected token, a missing token - is a FAILED build that
       carries the exact reason, so the admin never shows "deploying" for ever.
   Repository reads are stubbed; what is asserted is what ended up recorded. */

const env = (token: string) => ({ MAX_ORDER_QUANTITY: "20", GITHUB_DEPLOY_TOKEN: token, DEPLOY_TRIGGER_SECRET: "ci-secret-token-123", SITE_URL: "https://shop.test" } as unknown as Env);

const PRODUCT = {
  id: 1, slug: "glow-serum", name: "Radiance Glow Serum", description: "A bright serum.",
  price: 1500000, packageOptions: [], seoTitle: null, seoDescription: null,
};

type PublishRow = {
  id: number; productId: number; payload: unknown; publishedBy: string; buildStatus: string; publishRef: string;
  contentHash: string | null; deployError: string | null; deployHttpStatus: number | null; deployAttempts: number;
};
type BuildRow = {
  buildId: string; status: string; triggerPublishId: number | null; intendedPublications: { publishRef: string }[];
  verificationError: string | null; failedStep: string | null; lastEventAt: Date;
};

function harness() {
  const rows: PublishRow[] = [];
  const builds: BuildRow[] = [];
  const events: { buildId: string; step: string; status: string; message?: string | null }[] = [];
  const saved = {
    findBySlug: productsRepo.findBySlug, forProduct: productPagesRepo.forProduct, savePage: productPagesRepo.save,
    imagesForProduct: productsRepo.imagesForProduct, listActiveForProduct: testimonialsRepo.listActiveForProduct,
    findActive: discountTiersRepo.findActive, getRules: paymentRulesRepo.get,
    record: publishesRepo.record, recordDeployAttempt: publishesRepo.recordDeployAttempt,
    latestForProduct: publishesRepo.latestForProduct,
    sRecord: siteBuildsRepo.record, sAddEvent: siteBuildsRepo.addEvent, sMarkFailed: siteBuildsRepo.markFailed,
    sLatestForPublish: siteBuildsRepo.latestForPublish,
  };

  productsRepo.findBySlug = async () => PRODUCT as never;
  productPagesRepo.forProduct = async () => ({ summaryHtml: "<p>Summary</p>", sectionTitles: { benefits: "Why people love it", testimonials: "What customers say", whatsapp: "Real WhatsApp messages", howToUse: "How to use", faq: "Frequently asked questions", middleCta: "Ready to order?", order: "Place your order", finalCta: "Still thinking?" } }) as never;
  productPagesRepo.save = async () => ({ summaryHtml: "<p>Summary</p>" }) as never;
  // A publishable page has a photo with alt text: the SEO gate refuses a publish without one (see seoAudit).
  productsRepo.imagesForProduct = async () => [{ r2Key: "uploads/hero.jpg", altText: "Radiance glow serum bottle", width: 800, height: 800, variants: [] }] as never;
  testimonialsRepo.listActiveForProduct = async () => [] as never;
  discountTiersRepo.findActive = async () => [] as never;
  paymentRulesRepo.get = async () => ({ codStates: ["Lagos"], codBulkThreshold: 5 }) as never;

  publishesRepo.record = async (_db, input) => {
    const row = {
      id: rows.length + 1, productId: input.productId, payload: input.payload, publishedBy: input.publishedBy ?? "x",
      buildStatus: input.buildStatus ?? "triggered", publishRef: input.publishRef, contentHash: input.contentHash ?? null,
      deployError: null, deployHttpStatus: null, deployAttempts: 0,
    };
    rows.push(row);
    return row as never;
  };
  publishesRepo.recordDeployAttempt = async (_db, id, a) => {
    const row = rows.find((r) => r.id === id);
    if (!row) return false;
    Object.assign(row, { buildStatus: a.status, deployError: a.error, deployHttpStatus: a.httpStatus, deployAttempts: row.deployAttempts + 1 });
    return true;
  };
  publishesRepo.latestForProduct = async () => (rows[rows.length - 1] ?? null) as never;

  siteBuildsRepo.record = async (_db, input) => {
    const row = {
      buildId: input.buildId, status: input.status ?? "triggered", triggerPublishId: input.triggerPublishId ?? null,
      intendedPublications: input.intendedPublications as never, verificationError: null, failedStep: null, lastEventAt: new Date(),
    };
    builds.push(row);
    return row as never;
  };
  siteBuildsRepo.addEvent = async (_db, e) => { events.push(e); return {} as never; };
  siteBuildsRepo.markFailed = async (_db, buildId, error, step) => {
    const b = builds.find((x) => x.buildId === buildId);
    if (b) Object.assign(b, { status: "failed", verificationError: error, failedStep: step ?? null });
    return b as never;
  };
  siteBuildsRepo.latestForPublish = async (_db, id) =>
    ([...builds].reverse().find((b) => b.triggerPublishId === id) ?? null) as never;

  const restore = () => {
    productsRepo.findBySlug = saved.findBySlug; productPagesRepo.forProduct = saved.forProduct;
    productPagesRepo.save = saved.savePage; productsRepo.imagesForProduct = saved.imagesForProduct;
    testimonialsRepo.listActiveForProduct = saved.listActiveForProduct; discountTiersRepo.findActive = saved.findActive;
    paymentRulesRepo.get = saved.getRules; publishesRepo.record = saved.record;
    publishesRepo.recordDeployAttempt = saved.recordDeployAttempt; publishesRepo.latestForProduct = saved.latestForProduct;
    siteBuildsRepo.record = saved.sRecord; siteBuildsRepo.addEvent = saved.sAddEvent;
    siteBuildsRepo.markFailed = saved.sMarkFailed; siteBuildsRepo.latestForPublish = saved.sLatestForPublish;
  };
  return { rows, builds, events, restore, dispatches: [] as { body: Record<string, unknown> }[] };
}

async function withHarness(
  fetchImpl: (init: RequestInit) => Promise<Response>,
  run: (ctx: ReturnType<typeof harness>) => Promise<void>,
) {
  const originalFetch = globalThis.fetch;
  const ctx = harness();
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    ctx.dispatches.push({ body: JSON.parse(String(init?.body ?? "{}")) });
    return fetchImpl(init);
  }) as never;
  try { await run(ctx); } finally { globalThis.fetch = originalFetch; ctx.restore(); }
}

const db = {} as never;
const ok = async () => new Response(null, { status: 204 });

test("a page with no photo, or a photo without alt text, is refused before anything is recorded", async () => {
  for (const [images, code] of [[[], "no-image"], [[{ r2Key: "u/a.jpg", altText: "", width: 800, height: 800 }], "image-alt-missing"]] as const) {
    await withHarness(ok, async (ctx) => {
      productsRepo.imagesForProduct = async () => images as never;
      await assert.rejects(
        publishService.publish(db, env("tok"), "glow-serum", "owner@test"),
        (err: unknown) => err instanceof SeoBlockedError && err.issues.some((i) => i.code === code),
      );
      assert.equal(ctx.rows.length, 0, "no snapshot is recorded");
      assert.equal(ctx.dispatches.length, 0, "no build is started");
    });
  }
});

test("a publish gets a random pub_ + 20 hex ref and a queued build whose id is sent to GitHub", async () => {
  await withHarness(ok, async (ctx) => {
    const r = await publishService.publish(db, env("tok"), "glow-serum", "owner@test");
    assert.match(r.record.publishRef, PUBLISH_REF_PATTERN);
    assert.equal(r.reused, false);
    assert.equal(r.outcome, "dispatched");
    assert.equal(r.deployment.status, "triggered");
    assert.equal(ctx.builds.length, 1);
    const sent = (ctx.dispatches[0].body.client_payload ?? {}) as Record<string, unknown>;
    assert.equal(sent.build_id, r.buildId, "the run reports against the build the Worker already created");
    assert.equal(sent.publish_ref, r.record.publishRef);
  });
});

test("publishing identical content again reuses the publish: no new ref, and no second build while one runs", async () => {
  await withHarness(ok, async (ctx) => {
    const first = await publishService.publish(db, env("tok"), "glow-serum", "owner@test");
    const second = await publishService.publish(db, env("tok"), "glow-serum", "owner@test");
    assert.equal(ctx.rows.length, 1, "a second publish row must not be created");
    assert.equal(second.record.publishRef, first.record.publishRef);
    assert.equal(second.reused, true);
    assert.equal(second.outcome, "already-running");
    assert.equal(ctx.dispatches.length, 1, "GitHub is not asked twice for the same publish");
  });
});

test("a FAILED dispatch keeps the snapshot, records the exact reason, and fails the build instead of leaving it pending", async () => {
  await withHarness(async () => new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 }), async (ctx) => {
    const r = await publishService.publish(db, env("tok"), "glow-serum", "owner@test");
    assert.ok(r.record, "a failed deploy never means the publish failed");
    assert.equal(r.deployment.status, "failed");
    assert.match(r.deployment.error ?? "", /401.*Bad credentials/);
    assert.equal(ctx.rows.length, 1);
    assert.equal(ctx.rows[0].deployError, r.deployment.error);
    assert.equal(ctx.builds[0].status, "failed");
    assert.equal(ctx.builds[0].failedStep, "dispatch");
  });
});

test("a missing token is a FAILED build with the reason, not a silent pending", async () => {
  await withHarness(async () => { throw new Error("must not be called"); }, async (ctx) => {
    const r = await publishService.publish(db, env(""), "glow-serum", "owner@test");
    assert.equal(r.deployment.status, "pending");
    assert.match(r.deployment.error ?? "", /GITHUB_DEPLOY_TOKEN/);
    assert.equal(ctx.builds[0].status, "failed");
    assert.match(ctx.builds[0].verificationError ?? "", /GITHUB_DEPLOY_TOKEN/);
  });
});

test("changed content mints a NEW ref; unchanged content after a failure reuses the old one and retries it", async () => {
  await withHarness(async () => new Response("{}", { status: 500 }), async (ctx) => {
    const first = await publishService.publish(db, env("tok"), "glow-serum", "owner@test");
    const again = await publishService.publish(db, env("tok"), "glow-serum", "owner@test");
    assert.equal(again.record.publishRef, first.record.publishRef, "a failed deploy does not create another publish");
    assert.equal(ctx.rows.length, 1);
    assert.equal(again.outcome, "dispatched", "but it does try the build again");
    assert.equal(ctx.builds.length, 2);

    PRODUCT.name = "Radiance Glow Serum 2";
    try {
      const changed = await publishService.publish(db, env("tok"), "glow-serum", "owner@test");
      assert.notEqual(changed.record.publishRef, first.record.publishRef);
      assert.equal(ctx.rows.length, 2);
    } finally { PRODUCT.name = "Radiance Glow Serum"; }
  });
});

test("every publish writes a complete snapshot, so the build never reads a draft table", async () => {
  await withHarness(ok, async (ctx) => {
    await publishService.publish(db, env("tok"), "glow-serum", "owner@test");
    const payload = ctx.rows[0].payload as Record<string, unknown>;
    const page = (payload.page ?? {}) as Record<string, unknown>;
    for (const key of ["slug", "publishedAt", "product", "page", "images", "testimonials",
      "deliveryOptions", "discountTiers", "paymentRules"]) {
      assert.ok(key in payload, `the snapshot must carry ${key}`);
    }
    assert.ok("sectionTitles" in page, "the page snapshot must carry sectionTitles");
    assert.ok(Array.isArray(Object.keys(page.sectionTitles ?? {})) && Object.keys(page.sectionTitles ?? {}).length === 8,
      "sectionTitles must carry all eight headings");
  });
});

test("a published snapshot carries every package's discount tiers untouched (the storefront prices from this)", async () => {
  const tiers = [{ minQuantity: 1, discountBps: 2750 }, { minQuantity: 3, discountBps: 2709 }, { minQuantity: 5, discountBps: 2580 }];
  const packages = [
    { id: "a", label: "A", quantity: 1, price: 1500000, discountTiers: tiers },
    { id: "b", label: "B", quantity: 3, price: 3000000, discountTiers: [{ minQuantity: 2, discountBps: 1000 }] },
    { id: "c", label: "C", quantity: 1, price: 500000, discountTiers: [] },
  ];
  const original = PRODUCT.packageOptions;
  (PRODUCT as { packageOptions: unknown }).packageOptions = packages;
  try {
    await withHarness(ok, async (ctx) => {
      await publishService.publish(db, env("tok"), "glow-serum", "owner@test");
      const product = (ctx.rows[0].payload as { product: { packageOptions: typeof packages } }).product;
      assert.deepEqual(product.packageOptions, packages, "tiers, order and isolation survive the snapshot exactly");
      assert.deepEqual(product.packageOptions[1].discountTiers, [{ minQuantity: 2, discountBps: 1000 }], "package B kept ITS tiers, not A's");
    });
  } finally {
    (PRODUCT as { packageOptions: unknown }).packageOptions = original;
  }
});

test("a retry is a NEW build against the SAME publish and creates no second snapshot", async () => {
  await withHarness(ok, async (ctx) => {
    const published = await publishService.publish(db, env(""), "glow-serum", "owner@test");
    const retry = await publishService.redeploy(db, env("tok"), 1, "owner@test");
    assert.ok(retry);
    assert.equal(retry.publishId, published.record.id);
    assert.equal(retry.publishRef, published.record.publishRef);
    assert.equal(retry.deployment.status, "triggered");
    assert.equal(ctx.rows.length, 1, "a retry must NOT create a second snapshot");
    assert.equal(ctx.builds.length, 2, "it is its own build, so its steps are its own");
  });
});

test("retrying a product that was never published is null, not an error", async () => {
  await withHarness(ok, async () => {
    assert.equal(await publishService.redeploy(db, env("tok"), 1), null);
  });
});

/* Admin edits to GLOBAL content (discount tiers, payment rules) or a product's testimonials must regenerate the
   affected static pages, because published pages no longer ask the backend for that data at runtime. */
test("republishAffected rebuilds every published product, skips unknown ones, and never throws for a failed rebuild", async () => {
  const saved = { ids: publishesRepo.publishedProductIds, find: productsRepo.findById, pub: publishService.publish };
  const published: string[] = [];
  publishesRepo.publishedProductIds = async () => [1, 2, 3];
  productsRepo.findById = async (_db, id) => (id === 3 ? null : { id, slug: `p${id}` }) as never;
  publishService.publish = (async (_db: unknown, _env: unknown, slug: string) => {
    published.push(slug);
    if (slug === "p2") throw new Error("snapshot failed");
    return { outcome: "queued", reused: false };
  }) as never;
  try {
    const out = await publishService.republishAffected({} as never, env("t"), "admin@x.test");
    assert.deepEqual(published, ["p1", "p2"]);
    assert.equal(out.length, 2);
    assert.equal(out[0].slug, "p1");
    assert.equal(out[0].outcome, "queued");
    assert.equal(out[1].slug, "p2");
    assert.match(out[1].error ?? "", /snapshot failed/);
  } finally {
    publishesRepo.publishedProductIds = saved.ids; productsRepo.findById = saved.find; publishService.publish = saved.pub;
  }
});

test("republishAffected for one product does nothing when that product was never published", async () => {
  const saved = { latest: publishesRepo.latestForProduct, find: productsRepo.findById, pub: publishService.publish };
  let calls = 0;
  publishesRepo.latestForProduct = async (_db, id) => (id === 7 ? ({ id: 1 } as never) : (null as never));
  productsRepo.findById = async (_db, id) => ({ id, slug: `p${id}` }) as never;
  publishService.publish = (async () => { calls++; return { outcome: "queued", reused: false }; }) as never;
  try {
    assert.deepEqual(await publishService.republishAffected({} as never, env("t"), "a@x.test", { productId: 8 }), []);
    assert.equal(calls, 0);
    const r = await publishService.republishAffected({} as never, env("t"), "a@x.test", { productId: 7 });
    assert.equal(calls, 1);
    assert.equal(r[0].slug, "p7");
  } finally {
    publishesRepo.latestForProduct = saved.latest; productsRepo.findById = saved.find; publishService.publish = saved.pub;
  }
});

test("hasUnpublishedChanges compares what a publish would capture now with the newest publish's fingerprint", async () => {
  const original = publishService.assemble;
  const payload = { slug: "a", publishedAt: "t1", product: { price: 1900000 } };
  try {
    publishService.assemble = (async () => ({ ...payload, publishedAt: "t2" })) as never;
    const hash = await contentHashOf(payload);
    assert.equal(await publishService.hasUnpublishedChanges({} as never, {} as never, "a", { contentHash: hash }), false, "same content (publishedAt ignored)");
    publishService.assemble = (async () => ({ ...payload, product: { price: 3000000 } })) as never;
    assert.equal(await publishService.hasUnpublishedChanges({} as never, {} as never, "a", { contentHash: hash }), true, "an edited price");
    assert.equal(await publishService.hasUnpublishedChanges({} as never, {} as never, "a", null), null, "never published: no claim");
    assert.equal(await publishService.hasUnpublishedChanges({} as never, {} as never, "a", { contentHash: null }), null, "legacy publish without a fingerprint: no claim");
    publishService.assemble = (async () => { throw new Error("db down"); }) as never;
    assert.equal(await publishService.hasUnpublishedChanges({} as never, {} as never, "a", { contentHash: hash }), null, "a failed read makes no claim");
  } finally { publishService.assemble = original; }
});
