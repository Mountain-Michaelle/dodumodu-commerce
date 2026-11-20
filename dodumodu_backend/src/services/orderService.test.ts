import { test } from "node:test";
import assert from "node:assert/strict";
import type { Db } from "../db";
import type { Env } from "../env";
import type { OrderInput } from "../validation/orderSchema";
import { orderService, ProductNotFoundError, InvalidQuantityError, PackageNotFoundError, PaymentUnavailableError, PaymentMethodMismatchError } from "./orderService";
import { CodNotAvailableError } from "./codPolicyService";
import { ordersRepo } from "../data/ordersRepo";
import { productsRepo } from "../data/productsRepo";
import { discountTiersRepo, tiersForProduct } from "../data/discountTiersRepo";
import { paymentRulesRepo, CLOSED_PAYMENT_RULES } from "../data/paymentRulesRepo";
import { paymentService } from "./paymentService";

/* The COD gate is the one place where a hostile client can actually cost money:
   a refused delivery is a lost parcel. codPolicyService.test.ts proves the
   decision function; this file proves createOrder actually calls it, refuses
   BEFORE writing anything, and cannot be talked out of it by the request body.
   The repos are plain objects, so they are stubbed in place - no database. */
const db = {} as Db;
const env = { MAX_ORDER_QUANTITY: "20" } as unknown as Env;

const PRODUCT = { id: 1, slug: "glow-serum", name: "Glow", price: 1500000, packageOptions: [], active: true };
const TIERS = [{ id: 1, minQuantity: 2, discountPercent: 10, label: "Buy 2, save 10%", active: true }];

let inserted: unknown[] = [];
let rules = { codStates: ["Lagos", "Ogun", "Enugu", "Abuja"], codBulkThreshold: 5 };

function stubRepos() {
  ordersRepo.findByIdempotencyKey = async () => null;
  ordersRepo.insert = async (_db, row) => {
    inserted.push(row);
    return { id: inserted.length, ...row } as never;
  };
  // Written after the insert; without this the status-history INSERT reaches for
  // a real database connection.
  ordersRepo.writeStatusHistory = async () => undefined;
  productsRepo.findById = async () => PRODUCT as never;
  discountTiersRepo.findActive = async () => TIERS as never;
  paymentRulesRepo.get = async () => rules;
  // A pay-now order would otherwise try to reach the payment provider.
  paymentService.createCheckout = async () => "https://pay.test/checkout";
}
stubRepos();

function order(over: Partial<OrderInput> = {}): OrderInput {
  return {
    productId: 1,
    idempotencyKey: `key-${Math.random()}`,
    quantity: 1,
    customerName: "Chioma Adeyemi",
    phone: "08012345678",
    whatsapp: "08012345678",
    address: "12 Allen Avenue, Ikeja",
    state: "Lagos",
    deliveryDate: "tomorrow",
    paymentMethod: "cod",
    turnstileToken: "t",
    ...over,
  } as OrderInput;
}

test.beforeEach(() => {
  stubRepos();
  inserted = [];
  rules = { codStates: ["Lagos", "Ogun", "Enugu", "Abuja"], codBulkThreshold: 5 };
});

test("a COD order in an eligible state is accepted and written", async () => {
  const { order: created } = await orderService.createOrder(db, env, order({ state: "Lagos", quantity: 2 }));
  assert.equal(created.paymentMethod, "cod");
  assert.equal(created.status, "confirmed_cod");
  assert.equal(inserted.length, 1);
});

test("the reference is always ddmd- plus 15 unique hex chars: recognizable, non-guessable", async () => {
  await orderService.createOrder(db, env, order({ state: "Lagos" }));
  const reference = (inserted[0] as { reference: string }).reference;
  // A customer reads this back over the phone or types it into WhatsApp. The
  // fixed `ddmd-` prefix makes it recognizable in a thread or pasted sheet,
  // and 15 random hex chars (~1.15 quintillion) mean the sequence cannot be
  // walked and id conflicts are practically impossible.
  assert.equal(reference, reference.toLowerCase(), `reference must be lowercase: ${reference}`);
  assert.match(reference, /^ddmd-[0-9a-f]{15}$/, `reference must be ddmd- + 15 hex chars: ${reference}`);
});

test("references do not repeat, so the UNIQUE constraint is a backstop not a lottery", async () => {
  const seen = new Set<string>();
  for (let i = 0; i < 25; i++) {
    await orderService.createOrder(db, env, order({ state: "Lagos" }));
    seen.add((inserted[i] as { reference: string }).reference);
  }
  assert.equal(seen.size, 25, "25 orders must produce 25 distinct references");
});

test("COD outside the eligible states is refused, and nothing is written", async () => {
  await assert.rejects(
    () => orderService.createOrder(db, env, order({ state: "Kano" })),
    (err: unknown) => err instanceof CodNotAvailableError && err.reason === "state",
  );
  assert.equal(inserted.length, 0, "no order row may exist for a refused COD order");
});

test("COD at or above the bulk ceiling is refused, and nothing is written", async () => {
  for (const quantity of [5, 6, 20]) {
    await assert.rejects(
      () => orderService.createOrder(db, env, order({ state: "Lagos", quantity })),
      (err: unknown) => err instanceof CodNotAvailableError && err.reason === "bulk",
      `quantity ${quantity} must pay before dispatch`,
    );
  }
  assert.equal(inserted.length, 0);
});

test("raising the ceiling in the database relaxes the gate with no redeploy", async () => {
  rules = { codStates: ["Lagos"], codBulkThreshold: 10 };
  const { order: created } = await orderService.createOrder(db, env, order({ state: "Lagos", quantity: 7 }));
  assert.equal(created.quantity, 7);
  assert.equal(inserted.length, 1);
});

test("a missing rules row closes COD rather than opening it", async () => {
  paymentRulesRepo.get = async () => CLOSED_PAYMENT_RULES;
  await assert.rejects(
    () => orderService.createOrder(db, env, order({ state: "Lagos" })),
    (err: unknown) => err instanceof CodNotAvailableError,
  );
  assert.equal(inserted.length, 0);
  paymentRulesRepo.get = async () => rules;
});

test("the same order paid for up front is always accepted", async () => {
  // The gate must never block a paying customer, in any state, at any quantity.
  for (const [state, quantity] of [["Kano", 1], ["Lagos", 20], ["Other", 7]] as const) {
    const { order: created } = await orderService.createOrder(
      db, env, order({ state, quantity, paymentMethod: "pay_now" }),
    );
    assert.equal(created.status, "awaiting_payment", `${state} x${quantity} paid up front`);
  }
});

test("the quantity ceiling is still enforced before the payment gate", async () => {
  await assert.rejects(
    () => orderService.createOrder(db, env, order({ state: "Lagos", quantity: 21, paymentMethod: "pay_now" })),
    (err: unknown) => err instanceof InvalidQuantityError,
  );
});

test("an unknown product is refused before anything else happens", async () => {
  productsRepo.findById = async () => null as never;
  await assert.rejects(
    () => orderService.createOrder(db, env, order()),
    (err: unknown) => err instanceof ProductNotFoundError,
  );
  assert.equal(inserted.length, 0);
  productsRepo.findById = async () => PRODUCT as never;
});

test("a checkout failure writes NOTHING, so no zombie can hold the key hostage", async () => {
  // The provider call used to run AFTER the insert: OPay rejecting it left a
  // pay_now/awaiting_payment row behind, and every later attempt with that key
  // — even a COD one — replayed the dead order instead of creating a real one.
  paymentService.createCheckout = async () => { throw new Error("OPay 401"); };
  await assert.rejects(
    () => orderService.createOrder(db, env, order({ paymentMethod: "pay_now" })),
    (err: unknown) => err instanceof PaymentUnavailableError,
  );
  assert.equal(inserted.length, 0, "a failed checkout must leave no order row");
  paymentService.createCheckout = async () => "https://pay.test/checkout";
});

test("a key replayed with a different payment method is refused, not answered with the old order", async () => {
  ordersRepo.findByIdempotencyKey = async () =>
    ({ id: 7, paymentMethod: "pay_now", status: "awaiting_payment" }) as never;
  await assert.rejects(
    () => orderService.createOrder(db, env, order({ paymentMethod: "cod" })),
    (err: unknown) => err instanceof PaymentMethodMismatchError,
  );
  assert.equal(inserted.length, 0, "a mismatched replay must not write a second order");
  ordersRepo.findByIdempotencyKey = async () => null;
});

test("a same-method replay still returns the stored order and writes nothing", async () => {
  const stored = { id: 9, paymentMethod: "cod", status: "confirmed_cod" } as never;
  ordersRepo.findByIdempotencyKey = async () => stored;
  const { order: created } = await orderService.createOrder(db, env, order());
  assert.equal(created, stored, "the stored order wins — first successfully created order, full stop");
  assert.equal(inserted.length, 0, "a replay must not insert a duplicate");
  ordersRepo.findByIdempotencyKey = async () => null;
});


// ---- packages -----------------------------------------------------------------------------------
const PACKAGES = [
  { id: "single", label: "1 bottle", quantity: 1, price: 1500000 },
  { id: "trio", label: "Buy 2 get 1 free (3 bottles)", quantity: 3, price: 3000000 },
  { id: "legacy", label: "Old style package", price: 1200000 }, // saved before bundles: no quantity
];
const TIERS_SEED = [
  { id: 1, minQuantity: 1, discountPercent: 0, label: null, active: true, productId: null },
  { id: 2, minQuantity: 2, discountPercent: 10, label: "Buy 2", active: true, productId: null },
  { id: 3, minQuantity: 3, discountPercent: 20, label: "Buy 3", active: true, productId: null },
];
function withPackages(tiers: unknown[] = TIERS_SEED) {
  productsRepo.findById = async () => ({ ...PRODUCT, packageOptions: PACKAGES }) as never;
  discountTiersRepo.findActive = async () => tiers as never;
}
const last = () => inserted[inserted.length - 1] as Record<string, any>;

test("packages: a package is priced from the PRODUCT ROW, and the request cannot change it", async () => {
  withPackages();
  await orderService.createOrder(db, env, order({
    items: [{ packageId: "trio", count: 1 }], quantity: 1,
    // @ts-expect-error money fields are not part of the schema; a hostile client may still send them
    amount: 1, subtotal: 1, unitPrice: 1,
  }));
  const row = last();
  assert.equal(row.quantity, 3, "units come from the package, not the quantity the client claimed");
  assert.equal(row.subtotal, 3000000);
  assert.equal(row.discountPercent, 20);
  assert.equal(row.discountAmount, 600000);
  assert.equal(row.amount, 2400000);
  assert.equal(row.packageId, "trio");
  assert.deepEqual(row.packageItems, [{ id: "trio", label: "Buy 2 get 1 free (3 bottles)", quantity: 3, price: 3000000, count: 1 }]);
});

test("packages: several packages are summed, and the tier is chosen by total units", async () => {
  withPackages();
  await orderService.createOrder(db, env, order({ items: [{ packageId: "single", count: 1 }, { packageId: "trio", count: 1 }] }));
  const row = last();
  assert.equal(row.quantity, 4);
  assert.equal(row.subtotal, 4500000);
  assert.equal(row.discountPercent, 20);
  assert.equal(row.amount, 3600000);
  assert.equal(row.packageId, null, "more than one package: package_items is the record");
  assert.equal(row.packageItems.length, 2);
  assert.equal(row.unitPrice, Math.round(4500000 / 4));
});

test("packages: the same package sent twice is merged, never double-priced as two different lines", async () => {
  withPackages();
  await orderService.createOrder(db, env, order({ items: [{ packageId: "single", count: 1 }, { packageId: "single", count: 2 }] }));
  const row = last();
  assert.equal(row.packageItems.length, 1);
  assert.equal(row.packageItems[0].count, 3);
  assert.equal(row.quantity, 3);
});

test("packages: the older packageId + quantity shape still works and means 'this many of that package'", async () => {
  withPackages();
  await orderService.createOrder(db, env, order({ packageId: "single", quantity: 2 }));
  const row = last();
  assert.equal(row.quantity, 2);
  assert.equal(row.amount, 3000000 - 300000);
  assert.equal(row.unitPrice, 1500000);
});

test("packages: a package saved before bundles (no quantity) is a bundle of one", async () => {
  withPackages();
  await orderService.createOrder(db, env, order({ items: [{ packageId: "legacy", count: 2 }] }));
  const row = last();
  assert.equal(row.quantity, 2);
  assert.equal(row.packageItems[0].quantity, 1);
  assert.equal(row.subtotal, 2400000);
});

test("packages: unknown ids, empty selections and a missing selection are refused and write nothing", async () => {
  withPackages();
  for (const bad of [
    order({ items: [{ packageId: "nope", count: 1 }] }),
    order({ items: [{ packageId: "single", count: 1 }, { packageId: "ghost", count: 1 }] }),
    order({ items: [], packageId: undefined }),
    order({ items: undefined, packageId: undefined }),
  ]) {
    await assert.rejects(() => orderService.createOrder(db, env, bad), (e: unknown) => e instanceof PackageNotFoundError);
  }
  assert.equal(inserted.length, 0);
});

test("packages: counts must be whole numbers from 1, and total units may not pass the ceiling", async () => {
  withPackages();
  for (const items of [
    [{ packageId: "single", count: 0 }],
    [{ packageId: "single", count: -2 }],
    [{ packageId: "single", count: 1.5 }],
    [{ packageId: "single", count: 21 }],
    [{ packageId: "trio", count: 7 }], // 21 units
    [{ packageId: "trio", count: 4 }, { packageId: "single", count: 9 }], // 21 units across lines
  ]) {
    await assert.rejects(() => orderService.createOrder(db, env, order({ items })), (e: unknown) => e instanceof InvalidQuantityError, JSON.stringify(items));
  }
  assert.equal(inserted.length, 0);
});

test("packages: exactly the ceiling is allowed", async () => {
  withPackages();
  await orderService.createOrder(db, env, order({ items: [{ packageId: "trio", count: 6 }, { packageId: "single", count: 2 }], paymentMethod: "pay_now", state: "Lagos" }));
  assert.equal(last().quantity, 20);
});

test("packages: the pay-on-delivery ceiling counts TOTAL UNITS, so 2 trios (6 units) cannot sneak under it", async () => {
  withPackages();
  await assert.rejects(
    () => orderService.createOrder(db, env, order({ items: [{ packageId: "trio", count: 2 }], state: "Lagos" })),
    (e: unknown) => e instanceof CodNotAvailableError && e.reason === "bulk",
  );
  assert.equal(inserted.length, 0);
  await orderService.createOrder(db, env, order({ items: [{ packageId: "trio", count: 1 }, { packageId: "single", count: 1 }], state: "Lagos" }));
  assert.equal(last().quantity, 4);
});

test("packages: a product WITHOUT packages cannot be ordered by package id, and still prices unit x quantity", async () => {
  stubRepos();
  await assert.rejects(() => orderService.createOrder(db, env, order({ items: [{ packageId: "x", count: 1 }] })), (e: unknown) => e instanceof PackageNotFoundError);
  await orderService.createOrder(db, env, order({ quantity: 2 }));
  assert.equal(last().packageItems, null);
  assert.equal(last().unitPrice, 1500000);
  assert.equal(last().amount, 3000000 - 300000);
});

test("tiers per product: a product's own tiers replace the global set, and fall back to it when it has none", () => {
  const rows = [
    { productId: null, minQuantity: 1, discountPercent: 0 },
    { productId: null, minQuantity: 2, discountPercent: 10 },
    { productId: 7, minQuantity: 1, discountPercent: 0 },
    { productId: 7, minQuantity: 4, discountPercent: 30 },
    { productId: 8, minQuantity: 1, discountPercent: 5 },
  ];
  assert.deepEqual(tiersForProduct(rows, 7).map((t) => t.discountPercent), [0, 30]);
  assert.deepEqual(tiersForProduct(rows, 9).map((t) => t.discountPercent), [0, 10], "no tiers of its own: global");
  assert.deepEqual(tiersForProduct(rows, null).map((t) => t.discountPercent), [0, 10]);
  assert.ok(tiersForProduct(rows, 7).every((t) => t.productId === 7), "never a merge of both ladders");
});

test("tiers per product: the order is priced with the tiers looked up FOR THAT PRODUCT", async () => {
  withPackages();
  let askedFor: unknown;
  discountTiersRepo.findActive = async (_db: Db, productId?: number | null) => {
    askedFor = productId;
    return [{ id: 1, minQuantity: 1, discountPercent: 50, label: null, active: true, productId: 1 }] as never;
  };
  await orderService.createOrder(db, env, order({ items: [{ packageId: "single", count: 1 }] }));
  assert.equal(askedFor, 1);
  assert.equal(last().discountPercent, 50);
  assert.equal(last().amount, 750000);
});

test("previewOrder (held orders) prices a package order exactly like createOrder would", async () => {
  withPackages();
  const input = order({ items: [{ packageId: "single", count: 1 }, { packageId: "trio", count: 1 }] });
  const view = await orderService.previewOrder(db, env, input);
  await orderService.createOrder(db, env, input);
  const row = last();
  for (const k of ["quantity", "subtotal", "discountPercent", "discountAmount", "amount", "unitPrice", "packageId"]) {
    assert.deepEqual((view as Record<string, unknown>)[k], row[k], k);
  }
  assert.deepEqual(view.packageItems, row.packageItems);
});
