-- storefront_internal_rebuilds: one row per Worker code version (Cloudflare version_metadata.id) the cron has seen.
--
-- A new codebase build ships new storefront code but the pages baked into the Worker are still the old ones, so the Worker
-- asks for ONE rebuild of every published page, marked triggered_by = 'system:internal'. State lives in Postgres, not KV:
-- a KV write per deploy/retry would eat the free plan's ~1,000 writes/day, and the cron already talks to Postgres.
--
-- status: pending -> running -> done | failed      baked = a version the pipeline itself deployed (never rebuilt again)
CREATE TABLE IF NOT EXISTS storefront_internal_rebuilds (
  version_id      text        PRIMARY KEY,
  version_tag     text        NOT NULL DEFAULT '',
  status          text        NOT NULL DEFAULT 'pending',
  build_id        text,
  attempts        integer     NOT NULL DEFAULT 0,
  first_seen_at   timestamp   NOT NULL DEFAULT now(),
  last_attempt_at timestamp,
  note            text
);
