#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${PGBIN:?PostgreSQL 17 tools}" "${LUCKY_RULES_PATH:?Pinned rules.js}"
dir="$(mktemp -d)"
finish(){ local rc=$?; trap - EXIT; if [[ -f "$dir/db/postmaster.pid" ]];then "$PGBIN/pg_ctl" -D "$dir/db" -m immediate -w stop >/dev/null || rc=1;fi; rm -rf -- "$dir";exit "$rc"; }
trap finish EXIT
trap 'exit 130' INT TERM
umask 077
openssl req -newkey rsa:2048 -nodes -x509 -sha256 -days 1 -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1 -keyout "$dir/key.pem" -out "$dir/cert.pem" >/dev/null 2>&1
export LUCKY_LAB_TLS_KEY="$dir/key.pem" LUCKY_LAB_TLS_CERT="$dir/cert.pem"
export LUCKY_V5_PG_PORT=55893
fresh(){ node -p "require('crypto').randomBytes(24).toString('hex')"; }
export LUCKY_V5_PG_ADMIN_PW="$(fresh)" LUCKY_V5_PG_WRITER_PW="$(fresh)"
printf '%s\n' "$LUCKY_V5_PG_ADMIN_PW" > "$dir/pw"
"$PGBIN/initdb" -D "$dir/db" --no-locale --encoding=UTF8 --auth=scram-sha-256 --pwfile="$dir/pw" -U postgres >/dev/null
"$PGBIN/pg_ctl" -D "$dir/db" -l "$dir/log" -o "-p $LUCKY_V5_PG_PORT -h 127.0.0.1 -k '' -c shared_buffers=16MB -c max_connections=8" -w start >/dev/null
export PGPASSWORD="$LUCKY_V5_PG_ADMIN_PW"
psql_lab(){ "$PGBIN/psql" -Xq -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$LUCKY_V5_PG_PORT" -U postgres "$@"; }
psql_lab -d postgres <<SQL
CREATE ROLE lab_writer LOGIN NOSUPERUSER PASSWORD '$LUCKY_V5_PG_WRITER_PW';
CREATE DATABASE lucky_p2p_lab;
SQL
psql_lab -d lucky_p2p_lab -f ../v2/settlement.sql
unset PGPASSWORD
timeout 70s node integrated.mjs
"$PGBIN/pg_ctl" -D "$dir/db" -m fast -w restart -l "$dir/log" >/dev/null
timeout 15s node integrated.mjs --readback
