#!/usr/bin/env bash
set -euo pipefail
: "${PGBIN:?Path to PostgreSQL 17 binaries}"
cd "$(dirname "$0")"
dir="$(mktemp -d)"
port="${LUCKY_QA_PORT:-55901}"
[[ "$port" =~ ^55[0-9]{3}$ ]]
cleanup() {
  local rc=$?; trap - EXIT
  if [[ -f "$dir/db/postmaster.pid" ]]; then "$PGBIN/pg_ctl" -D "$dir/db" -m fast -w stop >/dev/null || rc=1; fi
  rm -rf -- "$dir"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
umask 077
pw="$(node -p "require('node:crypto').randomBytes(24).toString('hex')")"
printf '%s\n' "$pw" > "$dir/pw"
"$PGBIN/initdb" -D "$dir/db" --no-locale --encoding=UTF8 --auth=scram-sha-256 --pwfile="$dir/pw" -U lucky_wire_lab >/dev/null
"$PGBIN/pg_ctl" -D "$dir/db" -l "$dir/log" -o "-p $port -h 127.0.0.1 -k '' -c shared_buffers=16MB" -w start >/dev/null
PGPASSWORD="$pw" "$PGBIN/createdb" --host=127.0.0.1 -p "$port" -U lucky_wire_lab -w lucky_wire_lab
LUCKY_WIRE_PORT="$port" LUCKY_WIRE_PW="$pw" node lease-probe.mjs
