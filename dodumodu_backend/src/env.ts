// Shape of everything bound to a running instance of the app — vars, secrets,
// and bindings. Import this type wherever a route/service/repo needs `env`;
// never redeclare it.
//
// The same shape serves both runtimes. On the Worker the values come from
// wrangler ([vars], secrets, R2/KV bindings); in local Node they are assembled
// from the root .env plus the local shims in src/node/shims.ts. That is the
// whole difference between the two environments: this type does not change.
export type Env = {
  // vars (wrangler.toml [vars] / .env)
  R2_BUCKET_NAME: string;
  ENVIRONMENT: "sandbox" | "production";
  RATE_LIMIT_API_PER_MINUTE: string;
  /** Visitor writes are HMAC-keyed with this dedicated secret; never reuse another key. */
  ANALYTICS_IP_HMAC_SECRET: string;
  ANALYTICS_IP_HMAC_VERSION: string;
  /** Only the anonymous intent event is gated by this optimization switch. */
  ANALYTICS_WARMUP_ENABLED: string;
  /**
   * Order Assignment Mode (fulfilment routing). "false" (the default) keeps the
   * feature dark: the assign/unassign actions and the staff endpoint refuse,
   * and the panel hides the toggle. Flip to "true" to enable without a deploy
   * where the runtime allows it. Strictly additive and independently revertible.
   */
  ASSIGNMENT_MODE_ENABLED: string;
  RATE_LIMIT_ORDER_PER_PHONE_PER_HOUR: string;
  /**
   * Admin console read ceiling, per operator per minute. Separate from
   * RATE_LIMIT_API_PER_MINUTE on purpose - the console has its own budget and its
   * own keyspace, so operator browsing never competes with customer traffic.
   */
  RATE_LIMIT_ADMIN_PER_MINUTE: string;
  /**
   * Admin console WRITE ceiling, per operator per minute. Deliberately tighter
   * than the read ceiling: this covers order transitions, payment overrides, bulk
   * actions, uploads and publishes.
   */
  RATE_LIMIT_ADMIN_WRITES_PER_MINUTE: string;

  /* ---- abuse protection ---- */
  //
  // RL_AUTO_BLOCK is the only switch that can refuse an order automatically:
  // "off" | "shadow" | "on", defaulting to shadow. RL_MODE governs the long-window
  // volume rule, which never refuses anyone.
  RL_MODE: string;
  RL_AUTO_BLOCK: string;
  RL_V2_ENABLED: string;
  RL_VELOCITY_WINDOW_SECONDS: string;
  RL_VELOCITY_BLOCK_SECONDS: string;
  RL_V1_MIN_ORDERS: string;
  RL_V1_MIN_PHONES: string;
  RL_V2_MIN_ORDERS: string;
  RL_V2_MIN_PHONES: string;
  RL_V2_DEVICE_RATIO: string;
  RL_WINDOW_SECONDS: string;
  RL_BLOCK_SECONDS: string;
  RL_ABUSE_IP_POSTS: string;
  RL_ABUSE_DISTINCT_PHONES: string;
  RL_ABUSE_FAILURES: string;
  RL_ABUSE_SUCCESS_FLOOR: string;
  RL_IP_ALLOWLIST: string;
  RL_PHONE_MAX_OPEN: string;
  /** Optional; validated against wa.me / api.whatsapp.com before it is ever rendered. */
  SUPPORT_WHATSAPP_URL: string;
  /** Optional Slack webhook URL for §5.11 alerts. */
  REFERRED_SLACK_WEBHOOK_URL: string;

  /* ---- image pipeline (see src/config/imageConfig.ts for what each does) ---- */

  /** "transform" (Cloudflare /cdn-cgi/image) or "derivative" (admin-rendered). */
  IMAGE_MODE: string;
  MAX_UPLOAD_BYTES: string;
  /** Cloudflare cannot transform past 12,000px per side. */
  MAX_IMAGE_DIMENSION: string;
  IMAGE_KEY_PREFIX: string;
  IMAGE_WIDTHS_HERO: string;
  IMAGE_WIDTHS_GALLERY: string;
  IMAGE_WIDTHS_TESTIMONIAL: string;
  IMAGE_WIDTHS_THUMBNAIL: string;
  IMAGE_QUALITY_HERO: string;
  IMAGE_QUALITY_GALLERY: string;
  IMAGE_QUALITY_TESTIMONIAL: string;
  IMAGE_QUALITY_THUMBNAIL: string;
  /** s-maxage for public catalog JSON; the edge serves it without asking again. */
  CATALOG_EDGE_TTL: string;
  CATALOG_EDGE_SWR: string;
  /**
   * R2 custom domain that fronts the bucket, e.g. https://media.example.com.
   * Required in BOTH delivery modes and NOT used as a Worker route: no Worker sits
   * in the image path.
   */
  IMAGE_DELIVERY_BASE: string;
  /**
   * The PUBLIC storefront origin, e.g. https://yoursite.com.
   *
   * This is what the deployment verifier FETCHES to find out which publish is
   * actually live. It must be the public origin, not the API origin: the whole
   * point is to check the page a customer receives, and checking the API instead
   * would confirm nothing about what is being served.
   */
  SITE_URL: string;
  /** "off" = never render a page from the database: only pages baked into the build are served (no database read on any page view). Unset = unbaked slugs fall back to their saved snapshot. */
  STOREFRONT_DB_FALLBACK?: string;
  MAX_ORDER_QUANTITY: string;
  /** "on" opens POST /api/cart/checkout (one Paystack payment for a whole cart). Anything else: the cart page still works, paying is refused with a clear message. */
  CART_CHECKOUT?: string;
  /** Comma-separated CORS allowlist. See isOriginAllowed in app.ts. */
  ALLOWED_ORIGINS: string;
  /** Provider selected for new checkout attempts. */
  PAYMENT_DEFAULT_PROVIDER?: string;
  PAYMENT_ENABLED_PROVIDERS?: string;
  PAYSTACK_SECRET_KEY?: string;
  PAYSTACK_WEBHOOK_SECRET?: string;
  PAYSTACK_EXPECTED_DOMAIN?: "test" | "live";
  /** The one email sent to Paystack for orders that have none (the order form no longer asks). Defaults to payment@dodumo.com. */
  PAYSTACK_DEFAULT_EMAIL?: string;
  /** Cancelled/declined Pay now payments in 24h (per address or phone) before a wait applies. Default 5. */
  FAILED_PAYMENT_LIMIT?: string;
  PAYSTACK_CALLBACK_URL?: string;
  PAYSTACK_ALLOW_LEGACY_SIGNATURE?: string;
  /**
   * Optional comma-separated operator allowlist. Empty means "anyone Cloudflare
   * Access vouched for", which is correct while Access admits only the owner.
   * See resolvePrincipal in src/auth/adminAuth.ts - this is configuration read in
   * exactly one place, which is why no email address appears in a route file.
   */
  ADMIN_OPERATORS: string;

  /**
   * "1" only when Cloudflare Access really sits in front of the admin AND admin-auth v2 is on.
   * Otherwise the Access identity header is ignored, because without Access anyone can forge it.
   */
  TRUST_ACCESS_HEADER?: string;
  /** Public origin for links we hand out (device invites), e.g. https://shop.example.com. Optional: defaults to the platform-reported request origin. */
  ADMIN_PUBLIC_ORIGIN?: string;

  // admin-auth v2 (feature flag "0"/"1"; additive only, existing routes untouched)
  ADMIN_AUTH_V2: string;

  /**
   * The opaque admin URL namespace, e.g. "/e5he78f823523". Exactly one path
   * segment beginning with "/". Local development defaults to "/admin" when
   * unset; production must set it explicitly and never falls back.
   * Validated by resolveAdminBasePath in src/config/adminBase.ts.
   */
  ADMIN_BASE_PATH: string;
  /**
   * Optional. The opaque address the storefront posts orders to instead of "/create-order": one segment of 8-80 characters
   * (A-Z a-z 0-9 _ - ~), e.g. "rfdgttddj_fggfghhjh". Comma-separated: the first is the active address, the rest are still accepted
   * (rotation overlap). Unset = "/create-order", unchanged. Setting it also turns on the Origin gate. See src/config/orderApi.ts.
   */
  ORDER_PUBLIC_API?: string;
  /** Optional. "report" logs a refused Origin but lets the order through (safe rollout); anything else enforces. Only used with ORDER_PUBLIC_API. */
  ORDER_ORIGIN_CHECK?: string;
  /** Test-only: allows X-Test-IP to override the client IP. Exists only in .dev.vars. */
  ALLOW_TEST_IP: string;

  // secrets (wrangler secret put / .env)
  DATABASE_URL: string;
  TURNSTILE_SECRET_KEY: string;
  /** The PUBLIC Turnstile site key. Applied to every storefront page at request time (see services/turnstileInjection.ts). */
  TURNSTILE_SITE_KEY?: string;
  RECONCILE_CRON_SECRET: string;

  // admin-auth v2 secrets (Worker secrets only; see src/auth/config.ts)
  OTP_KEY: string;
  THROTTLE_KEY: string;
  TOTP_ENC_KEY: string;
  RESEND_API_KEY: string;
  TURNSTILE_SECRET: string;
  /** From address for login codes. Must be a Resend-verified sender/domain. */
  AUTH_FROM_EMAIL: string;
  /** Optional separate From for order mail (the order copy, "order not saved"). Falls back to AUTH_FROM_EMAIL. */
  ORDERS_FROM_EMAIL?: string;
  /** Optional separate From for held-spam and rotating-phone alerts. Falls back to AUTH_FROM_EMAIL. */
  ALERTS_FROM_EMAIL?: string;
  /**
   * Optional. Every verified order is also emailed here (comma-separated, max 3) the moment
   * it reaches the backend, independent of the database. Empty/unset = feature skipped.
   */
  ORDER_BACKUP_EMAIL?: string;
  /** Where orders held as verified spam are emailed (comma separated). Unset = nothing is ever held. */
  SPAM_ORDER_EMAIL?: string;
  /** Where rotating-phone-flood alerts are emailed (comma separated). Unset = every active admin's address. */
  RPF_ALERT_EMAIL?: string;
  /** "off" | "shadow" (default: log only) | "divert". */
  RL_SPAM_ACTION?: string;
  /** Orders one phone may place in 24h before further ones are held (default 5). */
  RL_SPAM_PHONE_MAX_24H?: string;
  RL_SPAM_SIMILAR_MIN?: string;
  RL_SPAM_BURST_MIN?: string;
  RL_SPAM_BURST_MINUTES?: string;
  RL_SPAM_WINDOW_HOURS?: string;
  /** "off" | "alert" (default). Alerts only; nothing is ever blocked automatically. */
  RL_RPF_MODE?: string;
  /** "off" silences the operational/security notice emails (services/adminNotices.ts). */
  ADMIN_NOTICE_MODE?: string;
  /** Where those notices go (comma separated). Unset = every active admin's address. */
  ADMIN_NOTICE_EMAIL?: string;
  /** "off" stops the rate-limit alert emails (services/rateLimitAlerts.ts); anything else leaves them on. */
  RL_ALERT_MODE?: string;
  /** Where rate-limit alerts go (comma separated). Unset = every active admin's address. */
  RATE_LIMIT_ALERT_EMAIL?: string;
  RL_RPF_DEVICE_PHONES?: string;
  RL_RPF_IP_PHONES?: string;
  RL_RPF_WINDOW_MINUTES?: string;

  /** "off" switches the blog's enforced writing rules (services/blogGates.ts) off; anything else leaves them on. */
  BLOG_PUBLISH_GATES?: string;

  // Build-deploy secrets — set via wrangler secret put; never committed.
  /** CI authenticates build-status mutations (mark-deployed/verified/failed) with this secret. */
  DEPLOY_TRIGGER_SECRET: string;
  /** The Worker authenticates GitHub repository_dispatch calls with this secret. */
  GITHUB_DEPLOY_TOKEN: string;

  // bindings — real R2/KV on the Worker, local shims under Node
  MEDIA_BUCKET: R2Bucket;
  RATE_LIMIT_KV: KVNamespace;
  /** Cloudflare's free version_metadata binding: which deployed code version is running. Absent under Node and in tests. */
  CF_VERSION_METADATA?: { id: string; tag: string; timestamp: string };
};
