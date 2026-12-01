#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${PGBIN:?PostgreSQL 17 bin required}"
dir="$(mktemp -d)"
cleanup(){ local rc=$?; trap - EXIT;if [[ -f "$dir/db/postmaster.pid" ]];then "$PGBIN/pg_ctl" -D "$dir/db" -m fast -w stop >/dev/null || rc=1;fi;rm -rf -- "$dir";exit "$rc"; }
trap cleanup EXIT
trap 'exit 130' INT TERM
umask 077
pw="$(node -p "require('crypto').randomBytes(24).toString('hex')")"
printf '%s\n' "$pw" > "$dir/pw"
"$PGBIN/initdb" -D "$dir/db" --no-locale --encoding=UTF8 --auth=scram-sha-256 --pwfile="$dir/pw" -U postgres >/dev/null
start(){ "$PGBIN/pg_ctl" -D "$dir/db" -l "$dir/log" -o "-p 55897 -h 127.0.0.1 -k '' -c shared_buffers=16MB -c max_connections=8" -w start >/dev/null; }
stop(){ "$PGBIN/pg_ctl" -D "$dir/db" -m fast -w stop >/dev/null; }
run(){ PGPASSWORD="$pw" "$PGBIN/psql" -XqAt -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 55897 -U postgres -d postgres "$@"; }
start
run -f layout.sql -f behavior.sql
stop;start
run -f restart.sql
stop;start
run -f verify.sql -f size.sql
r1="$dir/r1"; r2="$dir/r2"
stmt="select study.settle(0::smallint,4,decode(repeat('ab',32),'hex'),8,10,'{}');"
run -c "$stmt" > "$r1" & p1=$!
run -c "$stmt" > "$r2" & p2=$!
wait "$p1";wait "$p2"
[[ "$(cat "$r1" "$r2" | sort | paste -sd, -)" == "applied,duplicate" ]]
[[ "$(run -c 'select points from study.score where uid=8')" == 40 ]]
printf '%s\n' '{"check":"concurrent-same-ticket","passed":true,"applied":1,"duplicate":1,"remainingBalance":40}'
