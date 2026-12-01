#!/usr/bin/env bash
set -euo pipefail
: "${PGBIN:?PostgreSQL 17 binaries required}" "${LUCKY_LOCAL_RUNTIME:?Local profile path required}"
wd="$(mktemp -d /tmp/lucky-lease-native.XXXXXXXX)"
cleanup() { local r=$?; trap - EXIT; if [[ -f "$wd/db/postmaster.pid" ]]; then "$PGBIN/pg_ctl" -D "$wd/db" -m immediate -w stop >/dev/null || r=1; fi; rm -rf -- "$wd"; exit "$r"; }
trap cleanup EXIT
trap 'exit 130' INT TERM
umask 077
pw="$(node -p "require('node:crypto').randomBytes(24).toString('hex')")"
printf '%s\n' "$pw" > "$wd/pw"
"$PGBIN/initdb" -D "$wd/db" --no-locale --encoding=UTF8 --auth=scram-sha-256 --pwfile="$wd/pw" -U lease_qa >/dev/null
rm -f -- "$wd/pw" 
"$PGBIN/pg_ctl" -D "$wd/db" -l "$wd/log" -o "-h 127.0.0.1 -k '' -p 55845 -c shared_buffers=16MB -c max_connections=5" -w start >/dev/null || { cat "$wd/log" >&2; exit 1; }
LUCKY_BATCH_TEST_PASSWORD="$pw" node "$(dirname "$0")/resume-lookup-native.cjs"
