#!/usr/bin/env bash
set -euo pipefail
: "${PGBIN:?PostgreSQL 17 binaries required}" "${LUCKY_LOCAL_RUNTIME:?Local candidate runtime required}" "${LUCKY_LOCAL_CATALOG:?Local catalog templates required}"
base="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
cleanup() {
 local rc=$?; trap - EXIT
 for sub in "$work"/db-*; do
  if [[ -f "$sub/postmaster.pid" ]]; then "$PGBIN/pg_ctl" -D "$sub" -m immediate -w stop >/dev/null || rc=1; fi
 done
 rm -rf -- "$work"
 exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
n="${LUCKY_LOCAL_CELLS:-10}"; [[ "$n" =~ ^([1-9]|10)$ ]]
port="${LUCKY_LOCAL_FIRST_PORT:-55601}"; [[ "$port" =~ ^55[0-9]{3}$ ]]
a="$(node -p "require('node:crypto').randomBytes(20).toString('hex')")"
o="$(node -p "require('node:crypto').randomBytes(20).toString('hex')")"
printf '%s\n' "$a" > "$work/pw"
pids=()
for ((i=0;i<n;i++)); do
 (
  d="$work/db-$i"; p=$((port+i))
  "$PGBIN/initdb" -D "$d" --no-locale --encoding=UTF8 --auth=scram-sha-256 --pwfile="$work/pw" -U lucky_catalog_admin >/dev/null
  "$PGBIN/pg_ctl" -D "$d" -l "$work/log-$i" -o "-p $p -h 127.0.0.1 -k '' -c shared_buffers=16MB -c max_connections=16 -c max_prepared_transactions=0" -w start >/dev/null
  PGPASSWORD="$a" "$PGBIN/psql" -Xq -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$p" -U lucky_catalog_admin -d postgres <<SQL
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE lucky_catalog_operator LOGIN CREATEROLE NOSUPERUSER PASSWORD '$o';
GRANT pg_read_all_stats TO lucky_catalog_operator;
CREATE DATABASE lucky_catalog_qa OWNER lucky_catalog_operator;
SQL
  PGPASSWORD="$o" "$PGBIN/psql" -Xq -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$p" -U lucky_catalog_operator -d lucky_catalog_qa <<'SQL'
CREATE SCHEMA game;
CREATE SCHEMA auth;
CREATE TABLE game.rooms(status text);
CREATE TABLE auth.users(uid int);
INSERT INTO game.rooms VALUES ('untouched-sentinel');
INSERT INTO auth.users VALUES (1);
SQL
 ) &
 pids+=("$!")
done
err=0
for pid in "${pids[@]}"; do wait "$pid" || err=1; done
[[ "$err" = 0 ]]
LUCKY_LOCAL_CELLS="$n" LUCKY_LOCAL_FIRST_PORT="$port" LUCKY_LOCAL_OPERATOR_PW="$o" node "$base/ramp.cjs"
