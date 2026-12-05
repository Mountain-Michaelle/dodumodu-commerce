# Sourced by the workflow. Cloudflare's API is eventually consistent: right after an upload it can answer "Worker does not exist
# [code: 10007]" for the same Worker it just accepted. Retrying after a short wait is the documented-in-practice fix; a real error still
# fails after the last attempt.
retry() { # retry <attempts> <command...>
  local n=$1; shift; local i
  for i in $(seq 1 "$n"); do
    "$@" && return 0
    [ "$i" = "$n" ] || { echo "attempt $i/$n failed, retrying in $((i * 8))s"; sleep $((i * 8)); }
  done
  return 1
}
put_secret() { # put_secret <name> <config> <value>   (value passed on stdin, never on a command line or in the log)
  printf '%s' "$3" | npx wrangler@4 secret put "$1" -c "$2"
}
