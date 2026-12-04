#!/usr/bin/env bash
# Copies the whole database from OLD_URL to NEW_URL (a different Neon region) and PROVES the copy is identical before anything switches.
#   OLD_URL=... NEW_URL=... scripts/db-region-move.sh rehearsal|cutover
# rehearsal: reads OLD, rewrites NEW (which is empty/throwaway until cutover). Production is not touched and not frozen.
# cutover:   freezes OLD (database-level read-only: new orders FAIL cleanly, nothing is half-written), copies, then requires
#            OLD-before == OLD-after == NEW for every table (row count AND a content checksum). Any mismatch: OLD is unfrozen, exit 1.
#            On success OLD stays frozen (a read-only backup that nothing can diverge into). The caller switches the Worker afterwards.
# Other commands: unfreeze (undo the freeze on OLD), verify (compare OLD and NEW only).
set -Eeuo pipefail   # -E: the abort trap also fires for a failure inside a helper function
: "${OLD_URL:?}" "${NEW_URL:?}"
CMD=${1:-}
q() { psql "$1" -X -At -v ON_ERROR_STOP=1 -c "$2"; }

# One line per public table: name | rows | md5 of every row's text, in a stable order. Same types and settings on both servers, so equal data = equal lines.
fingerprint() {
  local sql; sql=$(q "$1" "SELECT string_agg(format('SELECT %L AS t, count(*)::text AS n, md5(coalesce(string_agg(x::text, ''|'' ORDER BY x::text), '''')) AS h FROM public.%I x', tablename, tablename), ' UNION ALL ' ORDER BY tablename) FROM pg_tables WHERE schemaname='public' AND tablename NOT LIKE E'\\\\_\\\\_%'")
  [ -n "$sql" ] || { echo "(no tables)"; return; }
  q "$1" "SELECT t||'|'||n||'|'||h FROM ($sql) s ORDER BY t"
}
dbname() { q "$1" "SELECT current_database()"; }
freeze() { local d; d=$(dbname "$OLD_URL"); q "$OLD_URL" "ALTER DATABASE \"$d\" SET default_transaction_read_only = on"
  [ "$(q "$OLD_URL" 'SHOW default_transaction_read_only')" = on ] || { echo "freeze did not take effect on a fresh connection"; return 1; }; }
# The freeze also blocks the command that lifts it, so this one session is opened read-write explicitly.
unfreeze() { local d; d=$(dbname "$OLD_URL"); PGOPTIONS="-c default_transaction_read_only=off" q "$OLD_URL" "ALTER DATABASE \"$d\" RESET default_transaction_read_only" >/dev/null
  [ "$(q "$OLD_URL" 'SHOW default_transaction_read_only')" = off ] || { echo "WARNING: OLD is still read-only"; return 1; }; echo "OLD unfrozen"; }
copy() {
  q "$NEW_URL" "DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public" >/dev/null
  pg_dump "$OLD_URL" --no-owner --no-privileges --format=plain | psql "$NEW_URL" -X -q -v ON_ERROR_STOP=1 >/dev/null
}
compare() { # compare <label-a> <file-a> <label-b> <file-b>
  if diff -u "$2" "$4" >/tmp/dbmove.diff; then echo "IDENTICAL: $1 == $3 ($(wc -l <"$2") tables)"; else echo "MISMATCH between $1 and $3:"; cat /tmp/dbmove.diff; return 1; fi
}
W=$(mktemp -d)
case "$CMD" in
  rehearsal)
    fingerprint "$OLD_URL" >"$W/old1"; copy; fingerprint "$OLD_URL" >"$W/old2"; fingerprint "$NEW_URL" >"$W/new"
    compare "OLD(before)" "$W/old1" "OLD(after)" "$W/old2" || echo "NOTE: production changed during the copy (normal while live). The cutover freezes it, so this cannot happen there."
    compare "OLD(after)" "$W/old2" "NEW" "$W/new" || true ;;
  cutover)
    trap 'echo "ABORT: unfreezing OLD"; unfreeze' ERR   # armed BEFORE the freeze, so even a half-applied freeze is undone
    freeze
    fingerprint "$OLD_URL" >"$W/old1"; copy; fingerprint "$OLD_URL" >"$W/old2"; [ -z "${TEST_TAMPER:-}" ] || q "$NEW_URL" "$TEST_TAMPER" >/dev/null; fingerprint "$NEW_URL" >"$W/new"
    compare "OLD(before)" "$W/old1" "OLD(after)" "$W/old2"; compare "OLD(after)" "$W/old2" "NEW" "$W/new"
    trap - ERR; echo "CUTOVER COPY VERIFIED: NEW is identical to OLD, OLD is frozen as a read-only backup." ;;
  verify)  fingerprint "$OLD_URL" >"$W/old"; fingerprint "$NEW_URL" >"$W/new"; compare OLD "$W/old" NEW "$W/new" ;;
  unfreeze) unfreeze ;;
  *) echo "usage: db-region-move.sh rehearsal|cutover|verify|unfreeze"; exit 2 ;;
esac
