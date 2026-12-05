-- order_timings: how the order request really went on a customer's phone, one row per order reference.
--
-- Purpose: decide with real data whether a connection warm-up or other speed work is worth building. Written by POST /order-timing
-- (a silent beacon sent right after an order is accepted). It holds numbers only: no name, phone, address, IP or token.
--   connect_ms  0 = the browser reused a connection it already had; > 0 = it paid for a new one (tcp + tls)
--   ttfb_ms     request sent -> first byte back (network + server)       server_ms  the Worker's own time (Server-Timing)
--   total_ms    the whole successful attempt                              attempts   tries it took (1 = first try)
CREATE TABLE IF NOT EXISTS order_timings (
  id           serial      PRIMARY KEY,
  reference    text        NOT NULL UNIQUE,
  created_at   timestamp   NOT NULL DEFAULT now(),
  attempts     smallint    NOT NULL DEFAULT 1,
  dns_ms       integer,
  connect_ms   integer,
  tls_ms       integer,
  ttfb_ms      integer,
  total_ms     integer,
  server_ms    integer,
  protocol     text,
  net_type     text,
  rtt_ms       integer,
  downlink     real,
  save_data    boolean,
  colo         text,
  country      text,
  payment      text
);
CREATE INDEX IF NOT EXISTS order_timings_created_idx ON order_timings (created_at);
