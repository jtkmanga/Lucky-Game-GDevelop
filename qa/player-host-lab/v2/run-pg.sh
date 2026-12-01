#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${PGBIN:?Path to PostgreSQL 17 tools}" "${LUCKY_RULES_PATH:?Pinned rules.js}"
dir="$(mktemp -d)"
cleanup(){ local rc=$?; trap - EXIT;if [[ -f "$dir/db/postmaster.pid" ]];then "$PGBIN/pg_ctl" -D "$dir/db" -m immediate -w stop >/dev/null || rc=1;fi;rm -rf -- "$dir";exit "$rc"; }
trap cleanup EXIT
trap 'exit 130' INT TERM
port=55896
fresh(){ node -p "require('crypto').randomBytes(24).toString('hex')"; }
pw="$(fresh)"; writerPw="$(fresh)"; playerPw="$(fresh)"
umask 077;printf '%s\n' "$pw" > "$dir/pw"
"$PGBIN/initdb" -D "$dir/db" --no-locale --encoding=UTF8 --auth=scram-sha-256 --pwfile="$dir/pw" -U postgres >/dev/null
# Debian binaries initialize a role matching the OS user unless -U is explicitly set.
"$PGBIN/pg_ctl" -D "$dir/db" -l "$dir/log" -o "-p $port -h 127.0.0.1 -k '' -c shared_buffers=16MB -c max_connections=8" -w start >/dev/null
export PGPASSWORD="$pw"
"$PGBIN/psql" -Xq -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port" -U postgres -d postgres <<SQL
CREATE ROLE lab_writer LOGIN NOSUPERUSER PASSWORD '$writerPw';
CREATE ROLE lab_player LOGIN NOSUPERUSER PASSWORD '$playerPw';
CREATE DATABASE lucky_p2p_lab;
SQL
"$PGBIN/psql" -Xq -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port" -U postgres -d lucky_p2p_lab -f settlement.sql
unset PGPASSWORD
LUCKY_V2_PG_PORT="$port" LUCKY_V2_PG_ADMIN_PW="$pw" LUCKY_V2_PG_WRITER_PW="$writerPw" LUCKY_V2_PG_PLAYER_PW="$playerPw" node pg-smoke.mjs
