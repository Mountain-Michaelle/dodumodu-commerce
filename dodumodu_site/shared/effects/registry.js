// The offer-strip effects: one entry per effect, and that is all it takes to add one (plus its stylesheet, styles/fx/eff-<id>.css).
// Read by the admin (names, descriptions, default words), the server (which ids are valid), the build (which stylesheets to make) and
// the storefront (how to build the effect's stage). A page ships and loads ONLY the active effect's stylesheet.
//
//   parts   the decorative elements the effect needs: [class, how many]. The effect's stylesheet draws and animates them.
//   hold    ms between messages
//   strikes extra random "moments" (a class toggled for ~0.5 s) during each message; 0 for none (the thunder effect uses it)
export const EFFECTS = [
  {
    id: "embers-v1", name: "Embers & sparks", version: "v1",
    parts: [["sns", 9], ["sne", 7]], hold: 2700, strikes: 0,
  },
  {
    id: "thunder-v1", name: "Thunder strike", version: "v1",
    parts: [["snb", 3], ["snh", 1]], hold: 3300, strikes: 2,
  },
  {
    id: "foil-v1", name: "Gold foil shimmer", version: "v1",
    parts: [["snband", 1], ["sng", 6]], hold: 3000, strikes: 0,
  },
  {
    id: "runner-v1", name: "Border light runner", version: "v1",
    parts: [["snlight", 2], ["snpulse", 1]], hold: 2900, strikes: 0,
  },
];
export const EFFECT_IDS = EFFECTS.map((e) => e.id);
export const DEFAULT_EFFECT_ID = "embers-v1";
export const EFFECT_LIMITS = { main: 40, sub: 40, texts: 10 };
/** when: "any" = every day the strip shows its messages; "sunday" = Sundays only. {discount} = the biggest saving a package earns. */
export const EFFECT_WHEN = /** @type {const} */ (["any", "sunday"]);
export const DEFAULT_EFFECT_TEXTS = [
  { main: "Sunday blessings", sub: "", when: "sunday", on: true },
  { main: "Free delivery", sub: "if you order now", when: "any", on: true },
  { main: "{discount}% discount", sub: "if you order now", when: "any", on: true },
];
export const effectById = (id) => EFFECTS.find((e) => e.id === id) || null;
