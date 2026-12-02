import { test } from "node:test";
import assert from "node:assert/strict";
import type { Db } from "../db";
import type { Env } from "../env";
import type { OrderInput } from "../validation/orderSchema";
import { orderService, ProductNotFoundError, InvalidQuantityError, PackageNotFoundError, PriceChangedError, PaymentUnavailableError, PaymentMethodMismatchError } from "./orderService";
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

test("a checkout failure preserves the order for payment-attempt recovery", async () => {
  // The order and attempt reservation now exist before the provider call.
  // A provider outage leaves a recoverable order rather than losing its intent.
  paymentService.createCheckout = async () => {
    assert.equal(inserted.length, 1, "order persistence must precede provider initialization");
    throw new Error("Paystack timeout");
  };
  await assert.rejects(
    () => orderService.createOrder(db, env, order({ paymentMethod: "pay_now" })),
    (err: unknown) => err instanceof PaymentUnavailableError,
  );
  assert.equal(inserted.length, 1, "the order must be persisted before provider initialization");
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


// ---- packages: each owns its quantity tiers (basis points) -----------------------------------------
const PACKAGES = [
  { id: "single", label: "1 bottle", quantity: 1, price: 1500000, discountTiers: [{ minQuantity: 1, discountBps: 0 }, { minQuantity: 3, discountBps: 1000 }] },
  { id: "duo", label: "2 bottles", quantity: 2, price: 2700000, discountTiers: [{ minQuantity: 1, discountBps: 2750 }, { minQuantity: 2, discountBps: 3000 }, { minQuantity: 4, discountBps: 4000 }] },
  { id: "trio", label: "Buy 2 get 1 free (3 bottles)", quantity: 3, price: 3000000, discountTiers: [{ minQuantity: 1, discountBps: 2709 }] },
  { id: "plain", label: "No discounts", quantity: 1, price: 1000000, discountTiers: [] },
  { id: "old", label: "Saved with one whole percent", quantity: 1, price: 1200000, discountPercent: 20 }, // before tiers existed
  { id: "ancient", label: "Saved before bundles and discounts", price: 1200000 },
];
// Global tiers that would give EVERY quantity 50% off: a package must never see them.
const GLOBAL_TIERS = [{ id: 1, minQuantity: 1, discountPercent: 50, label: null, active: true, productId: null }];
let tierLookups = 0;
function withPackages() {
  tierLookups = 0;
  productsRepo.findById = async () => ({ ...PRODUCT, packageOptions: PACKAGES }) as never;
  discountTiersRepo.findActive = async () => { tierLookups += 1; return GLOBAL_TIERS as never; };
}
const last = () => inserted[inserted.length - 1] as Record<string, any>;
const place = (packageId: string, quantity: number, over: Record<string, unknown> = {}) =>
  orderService.createOrder(db, env, order({ packageId, quantity, paymentMethod: "pay_now", ...over } as never));

test("packages: every quantity threshold of a package resolves to its own tier (highest not above the quantity)", async () => {
  withPackages();
  const bpsAt = async (id: string, qty: number) => { await place(id, qty); return last().discountBps; };
  // duo: 1 -> 27.5%, 2-3 -> 30%, 4+ -> 40%
  assert.deepEqual([await bpsAt("duo", 1), await bpsAt("duo", 2), await bpsAt("duo", 3), await bpsAt("duo", 4), await bpsAt("duo", 5), await bpsAt("duo", 10)],
    [2750, 3000, 3000, 4000, 4000, 4000]);
  // single: 1-2 -> 0%, 3+ -> 10%
  assert.deepEqual([await bpsAt("single", 1), await bpsAt("single", 2), await bpsAt("single", 3), await bpsAt("single", 20)], [0, 0, 1000, 1000]);
});

test("packages: decimal percentages are priced and stored EXACTLY (27.09% of 30,000 x 2)", async () => {
  withPackages();
  await place("trio", 2);
  const row = last();
  assert.equal(row.subtotal, 6000000);
  assert.equal(row.discountBps, 2709, "the exact figure is kept in basis points");
  assert.equal(row.discountPercent, 27, "the whole-number column carries the nearest whole percent for older readers");
  assert.equal(row.discountAmount, 1625400, "6,000,000 x 2709 / 10,000 = 1,625,400 kobo");
  assert.equal(row.amount, 4374600, "the total for the whole quantity, after the discount");
  assert.deepEqual(row.packageItems, [{ id: "trio", label: "Buy 2 get 1 free (3 bottles)", quantity: 3, price: 3000000, discountBps: 2709, count: 2 }]);
});

test("packages: the order records the tier that applied, never what the client claims", async () => {
  withPackages();
  await orderService.createOrder(db, env, order({
    packageId: "duo", quantity: 2, paymentMethod: "pay_now",
    // @ts-expect-error money fields are not part of the schema; a hostile client may still send them
    amount: 1, subtotal: 1, unitPrice: 1, discountPercent: 99, discountBps: 9000,
  }));
  assert.equal(last().discountBps, 3000);
  assert.equal(last().amount, 5400000 - 1620000);
});

test("packages: switching packages at the same quantity changes the discount, and each package keeps its own", async () => {
  withPackages();
  const seen: Record<string, number[]> = {};
  for (const id of ["single", "duo", "trio", "single", "duo"]) {
    await place(id, 3);
    (seen[id] ||= []).push(last().discountBps);
  }
  assert.deepEqual(seen, { single: [1000, 1000], duo: [3000, 3000], trio: [2709] });
});

test("packages: no discount list, or no tier at the quantity, means no discount", async () => {
  withPackages();
  await place("plain", 5); assert.equal(last().discountBps, 0); assert.equal(last().amount, 5000000);
  await place("single", 2); assert.equal(last().discountBps, 0, "single starts discounting at 3");
});

test("packages: a package saved with one whole percent still discounts, as a quantity-1 tier", async () => {
  withPackages();
  await place("old", 1); assert.equal(last().discountBps, 2000); assert.equal(last().amount, 960000);
  await place("old", 4); assert.equal(last().discountBps, 2000, "the same percent at any quantity, as it always was");
  await place("ancient", 2); assert.equal(last().discountBps, 0); assert.equal(last().quantity, 2);
});

test("packages: global tiers are never consulted for a package (no tier lookup at all)", async () => {
  withPackages();
  await place("plain", 1);
  assert.equal(tierLookups, 0, "the package is priced from the product row alone");
  assert.equal(last().discountBps, 0, "not the global 50%");
});

test("packages: a bundle's size counts in the order's total ITEMS, not in its discount", async () => {
  withPackages();
  await place("trio", 2);
  assert.equal(last().quantity, 6, "6 bottles ship");
  assert.equal(last().unitPrice, 1000000, "average per bottle BEFORE discount (as unit_price always is): 60,000 / 6");
});

test("packages: an unknown package, or none at all, is refused and writes nothing", async () => {
  withPackages();
  for (const bad of [order({ packageId: "nope", quantity: 1 }), order({ packageId: undefined, quantity: 1 })]) {
    await assert.rejects(() => orderService.createOrder(db, env, bad), (e: unknown) => e instanceof PackageNotFoundError);
  }
  assert.equal(inserted.length, 0);
});

test("packages: the quantity must be a whole number from 1, and total ITEMS may not pass the ceiling", async () => {
  withPackages();
  for (const quantity of [0, -2, 1.5, 21]) {
    await assert.rejects(() => place("single", quantity), (e: unknown) => e instanceof InvalidQuantityError, String(quantity));
  }
  await assert.rejects(() => place("trio", 7), (e: unknown) => e instanceof InvalidQuantityError); // 21 bottles
  assert.equal(inserted.length, 0);
});

test("packages: exactly the ceiling of items is allowed, and the top tier applies there", async () => {
  withPackages();
  await place("single", 20); // 20 items
  assert.equal(last().quantity, 20); assert.equal(last().discountBps, 1000);
  await place("trio", 6); // 18 items
  assert.equal(last().quantity, 18);
});

test("packages: the pay-on-delivery ceiling counts ITEMS, so 2 trios (6 bottles) cannot sneak under it", async () => {
  withPackages();
  await assert.rejects(
    () => orderService.createOrder(db, env, order({ packageId: "trio", quantity: 2, state: "Lagos" })),
    (e: unknown) => e instanceof CodNotAvailableError && e.reason === "bulk",
  );
  assert.equal(inserted.length, 0);
  await orderService.createOrder(db, env, order({ packageId: "trio", quantity: 1, state: "Lagos" })); // 3 items
  assert.equal(last().quantity, 3);
});

test("price guard: the total the customer was shown must equal the server's, or the order is refused untouched", async () => {
  withPackages();
  await place("duo", 2, { expectedAmount: 3780000 });
  assert.equal(last().amount, 3780000, "5,400,000 less 30% = 3,780,000: matches, so the order is placed");
  inserted = [];
  for (const shown of [3780001, 3779999, 0, 5400000]) {
    await assert.rejects(() => place("duo", 2, { expectedAmount: shown }), (e: unknown) => e instanceof PriceChangedError && e.currentAmount === 3780000, String(shown));
  }
  assert.equal(inserted.length, 0, "nothing written");
  await place("duo", 2); // a client that does not send it (older page) is priced normally
  assert.equal(last().amount, 3780000);
});

test("price guard: a mismatch is refused BEFORE any payment checkout is created", async () => {
  withPackages();
  let checkouts = 0;
  const original = paymentService.createCheckout;
  paymentService.createCheckout = async () => { checkouts += 1; return "https://pay.example/x"; };
  try {
    await assert.rejects(() => place("duo", 1, { expectedAmount: 1 }), PriceChangedError);
    assert.equal(checkouts, 0, "no checkout session for an order that was refused");
    await place("duo", 1, { expectedAmount: 1957500 });
    assert.equal(checkouts, 1);
  } finally { paymentService.createCheckout = original; }
});

test("price guard: also protects a product without packages", async () => {
  stubRepos();
  await assert.rejects(() => orderService.createOrder(db, env, order({ quantity: 2, expectedAmount: 1 })), PriceChangedError);
  await orderService.createOrder(db, env, order({ quantity: 2, expectedAmount: 2700000 }));
  assert.equal(last().amount, 2700000);
});

test("packages: a product WITHOUT packages cannot be ordered by package id, and still prices unit x quantity with its tiers", async () => {
  stubRepos();
  await assert.rejects(() => orderService.createOrder(db, env, order({ packageId: "x", quantity: 1 })), (e: unknown) => e instanceof PackageNotFoundError);
  await orderService.createOrder(db, env, order({ quantity: 2 }));
  assert.equal(last().packageItems, null);
  assert.equal(last().unitPrice, 1500000);
  assert.equal(last().amount, 3000000 - 300000);
  assert.equal(last().discountBps, 1000, "the whole-percent tier, in basis points");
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

test("tiers per product: a product WITHOUT packages is priced with the tiers looked up FOR THAT PRODUCT", async () => {
  stubRepos();
  let askedFor: unknown;
  discountTiersRepo.findActive = async (_db: Db, productId?: number | null) => {
    askedFor = productId;
    return [{ id: 1, minQuantity: 1, discountPercent: 50, label: null, active: true, productId: 1 }] as never;
  };
  await orderService.createOrder(db, env, order({ quantity: 1 }));
  assert.equal(askedFor, 1);
  assert.equal(last().discountPercent, 50);
  assert.equal(last().amount, 750000);
});

test("previewOrder (held orders) prices a package order exactly like createOrder would", async () => {
  withPackages();
  const input = order({ packageId: "trio", quantity: 2, paymentMethod: "pay_now" });
  const view = await orderService.previewOrder(db, env, input);
  await orderService.createOrder(db, env, input);
  const row = last();
  for (const k of ["quantity", "subtotal", "discountPercent", "discountBps", "discountAmount", "amount", "unitPrice", "packageId"]) {
    assert.deepEqual((view as Record<string, unknown>)[k], row[k], k);
  }
  assert.deepEqual(view.packageItems, row.packageItems);
});

/* ---- speed: independent reads in flight together; bookkeeping after the response on the public route ---- */
import { notificationService } from "./notificationService";

test("the payment-rules read and the discount-tier read are in flight together (one wait, not two)", async () => {
  const events: string[] = [];
  const slow = <T>(tag: string, value: T) => async (): Promise<T> => { events.push(`start:${tag}`); await new Promise((r) => setTimeout(r, 30)); events.push(`end:${tag}`); return value; };
  paymentRulesRepo.get = slow("rules", rules) as never;
  discountTiersRepo.findActive = slow("tiers", TIERS) as never;
  await orderService.createOrder(db, env, order({ state: "Lagos" }));
  assert.deepEqual(events.slice(0, 2).sort(), ["start:rules", "start:tiers"], `both reads start before either finishes: ${events.join(",")}`);
});

test("a refused COD order still writes nothing even though the tier read ran alongside", async () => {
  await assert.rejects(() => orderService.createOrder(db, env, order({ state: "Kano" })), CodNotAvailableError);
  assert.equal(inserted.length, 0);
});

test("with a defer hook the response does not wait for history/notification; run later they happen, in order", async () => {
  const calls: string[] = [];
  ordersRepo.writeStatusHistory = async () => { calls.push("history"); };
  notificationService.createForAdmins = (async () => { calls.push("notify"); }) as never;
  const held: { run?: () => Promise<void> } = {};
  const { order: created } = await orderService.createOrder(db, env, order({ state: "Lagos" }), { defer: (work) => { held.run = work; } });
  assert.equal(created.status, "confirmed_cod");
  assert.equal(inserted.length, 1, "the order itself is stored before it returns");
  assert.deepEqual(calls, [], "nothing of the bookkeeping has run when createOrder returns");
  assert.ok(held.run, "it was handed to the hook");
  await held.run!();
  assert.deepEqual(calls, ["history", "notify"], "history first, then the notification, exactly as inline");
});

test("a failing deferred step is swallowed and the next step still runs", async () => {
  const calls: string[] = [];
  ordersRepo.writeStatusHistory = async () => { calls.push("history"); throw new Error("db down"); };
  notificationService.createForAdmins = (async () => { calls.push("notify"); }) as never;
  const held: { run?: () => Promise<void> } = {};
  await orderService.createOrder(db, env, order({ state: "Lagos" }), { defer: (work) => { held.run = work; } });
  await assert.doesNotReject(() => held.run!());
  assert.deepEqual(calls, ["history", "notify"]);
});

test("without a hook (admin console, scripts) the bookkeeping is awaited inline, as before", async () => {
  const calls: string[] = [];
  ordersRepo.writeStatusHistory = async () => { calls.push("history"); };
  notificationService.createForAdmins = (async () => { calls.push("notify"); }) as never;
  await orderService.createOrder(db, env, order({ state: "Lagos" }));
  assert.deepEqual(calls, ["history", "notify"], "both done by the time createOrder returned");
});

test("with auto-assign switched ON nothing is deferred: history, assign and notification stay inline and in order", async () => {
  const calls: string[] = [];
  ordersRepo.writeStatusHistory = async () => { calls.push("history"); };
  const { assignmentRepo } = await import("../data/assignmentRepo");
  assignmentRepo.autoAssignToPrimary = (async () => { calls.push("assign"); }) as never;
  notificationService.createForAdmins = (async () => { calls.push("notify"); }) as never;
  let deferred = false;
  await orderService.createOrder(db, { ...env, ASSIGNMENT_MODE_ENABLED: "true" } as unknown as Env, order({ state: "Lagos" }), { defer: () => { deferred = true; } });
  assert.equal(deferred, false);
  assert.deepEqual(calls, ["history", "assign", "notify"]);
});
