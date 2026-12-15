-- Blog CMS. Additive only: nothing here touches products, orders, checkout or the existing publish tables.
--
-- A post has two faces:
--   * the WORKING COPY (the columns below): what the editor saves, always a draft until published;
--   * the PUBLISHED SNAPSHOT (`published`, jsonb): a frozen, already-sanitized copy written by Publish. The storefront build renders
--     ONLY from the snapshot, so a half-finished edit can never reach customers and a failed build never changes what is live.
-- `status` says where the post is in its life; a post is live exactly when status = 'published' AND published IS NOT NULL.
CREATE TABLE IF NOT EXISTS blog_categories (
  id          serial PRIMARY KEY,
  slug        text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS blog_posts (
  id                 serial PRIMARY KEY,
  slug               text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 90),
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  title              text NOT NULL DEFAULT '',
  excerpt            text NOT NULL DEFAULT '',
  body_html          text NOT NULL DEFAULT '',          -- sanitized on every save; never the raw editor output
  category_id        integer REFERENCES blog_categories(id) ON DELETE SET NULL,
  tags               jsonb NOT NULL DEFAULT '[]'::jsonb,
  author_name        text NOT NULL DEFAULT '',
  author_role        text NOT NULL DEFAULT '',
  -- Search intent: what the reader is trying to do, the one query this post is for, and the words that naturally go with it.
  search_intent      text NOT NULL DEFAULT '' CHECK (search_intent IN ('', 'informational', 'commercial', 'transactional', 'navigational')),
  focus_query        text NOT NULL DEFAULT '',
  related_terms      jsonb NOT NULL DEFAULT '[]'::jsonb,
  cover_r2_key       text,
  cover_alt          text NOT NULL DEFAULT '',
  cover_width        integer,
  cover_height       integer,
  cover_variants     jsonb NOT NULL DEFAULT '[]'::jsonb,
  videos             jsonb NOT NULL DEFAULT '[]'::jsonb, -- approved providers only: [{ provider, videoId, title, thumbKey, thumbAlt, ... }]
  related_products   jsonb NOT NULL DEFAULT '[]'::jsonb, -- product slugs suggested under the article
  cta_product_slug   text NOT NULL DEFAULT '',
  cta_text           text NOT NULL DEFAULT '',
  seo_title          text NOT NULL DEFAULT '',
  seo_description    text NOT NULL DEFAULT '',
  canonical_url      text NOT NULL DEFAULT '',
  indexable          boolean NOT NULL DEFAULT true,
  featured           boolean NOT NULL DEFAULT false,
  featured_order     integer NOT NULL DEFAULT 0,
  published          jsonb,                              -- the frozen snapshot the build renders; NULL = not live
  published_hash     text,                               -- fingerprint of that snapshot: publishing identical content changes nothing
  published_at       timestamp,                          -- when the CURRENT live version first went live (public "published" date)
  content_updated_at timestamp,                          -- when the live content last changed (public "updated" date, sitemap lastmod)
  first_published_at timestamp,
  created_by         text NOT NULL DEFAULT '',
  updated_by         text NOT NULL DEFAULT '',
  created_at         timestamp NOT NULL DEFAULT now(),
  updated_at         timestamp NOT NULL DEFAULT now(),
  CONSTRAINT blog_posts_live_has_snapshot CHECK (status <> 'published' OR published IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS blog_posts_status_idx ON blog_posts (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS blog_posts_featured_idx ON blog_posts (featured_order, id) WHERE featured AND status = 'published';
CREATE INDEX IF NOT EXISTS blog_posts_category_idx ON blog_posts (category_id);

-- A post whose address changed keeps answering at the old one (permanent redirect, written into the static assets at build time).
CREATE TABLE IF NOT EXISTS blog_slug_redirects (
  old_slug    text PRIMARY KEY CHECK (old_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  post_id     integer NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
  created_at  timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS blog_slug_redirects_post_idx ON blog_slug_redirects (post_id);
