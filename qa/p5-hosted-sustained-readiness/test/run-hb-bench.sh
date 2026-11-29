#!/usr/bin/env bash
set -euo pipefail
: "${PGBIN:?PostgreSQL 17 binaries required}"
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
cleanup(){ local st=$?; trap - EXIT
 if [[ -e "$tmp/db/postmaster.pid" ]] && ! "$PGBIN/pg_ctl" -D "$tmp/db" -m fast -w stop >/dev/null 2>&1; then exit 1; fi
 rm -rf -- "$tmp"
 printf 'CATALOG_TEARDOWN {"scratchRemoved":true}\n'
 exit "$st"
}
trap cleanup EXIT
port="${LUCKY_CATALOG_PORT:-55581}"; [[ "$port" =~ ^[0-9]{4,5}$ ]]
a="$(node -p "require('node:crypto').randomBytes(24).toString('hex')")"
o="$(node -p "require('node:crypto').randomBytes(24).toString('hex')")"
printf '%s\n' "$a" > "$tmp/pw"
"$PGBIN/initdb" -D "$tmp/db" --no-locale --encoding=UTF8 --auth=scram-sha-256 --pwfile="$tmp/pw" -U lucky_catalog_admin >/dev/null
"$PGBIN/pg_ctl" -D "$tmp/db" -l "$tmp/server.log" -o "-p $port -h 127.0.0.1 -k ''" -w start >/dev/null
s=(-h 127.0.0.1 -p "$port" -U lucky_catalog_admin)
PGPASSWORD="$a" "$PGBIN/psql" -Xq -v ON_ERROR_STOP=1 "${s[@]}" -d postgres <<SQL
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE lucky_catalog_operator LOGIN CREATEROLE NOSUPERUSER PASSWORD '$o';
CREATE DATABASE lucky_catalog_qa OWNER lucky_catalog_operator;
SQL
PGPASSWORD="$o" "$PGBIN/psql" -Xq -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port" -U lucky_catalog_operator -d lucky_catalog_qa <<'SQL'
CREATE SCHEMA game;
CREATE SCHEMA auth;
CREATE TABLE game.rooms(status text);
CREATE TABLE auth.users(uid int);
INSERT INTO game.rooms VALUES ('previous-staging');
INSERT INTO auth.users VALUES (1);
SQL
case "${LUCKY_REHEARSAL_MODE:-standard}" in standard) suite=native;; staggered) suite=staggered;; monitor) suite=monitor;; integrated) suite=integrated;; natural) suite=natural;; faults) suite=faults;; turnover) suite=turnover;; hb-bench) suite=hb-bench;; *) exit 2;; esac
LUCKY_CATALOG_OPERATOR_URL="postgresql://lucky_catalog_operator:$o@127.0.0.1:$port/lucky_catalog_qa" node --test "$here/$suite.test.cjs"
