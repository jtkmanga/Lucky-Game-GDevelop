#!/usr/bin/env bash
set -euo pipefail
bin=${1:?explicit PostgreSQL 17 bin path}
sql=${2:?exact rehearsal SQL}
case "$bin" in /*) ;; *) exit 2;; esac
[[ $("$bin/postgres" --version) == 'postgres (PostgreSQL) 17.'* ]]
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
"$bin/initdb" -D "$dir/db" -A reject -U boot --no-locale -E UTF8 >/dev/null
{
 cat <<'SQL'
CREATE ROLE rehearsal_installer LOGIN CREATEROLE NOINHERIT NOBYPASSRLS NOSUPERUSER;
GRANT CREATE ON DATABASE postgres TO rehearsal_installer;
DO $$ DECLARE i int; BEGIN FOR i IN 1..10000 LOOP
 CREATE TABLE public.seed_pg_oid(n int);
 IF 'public.seed_pg_oid'::regclass::oid>=16384 THEN DROP TABLE public.seed_pg_oid; RETURN; END IF;
 DROP TABLE public.seed_pg_oid;
 END LOOP; RAISE EXCEPTION 'Expected normal PostgreSQL object OIDs'; END $$;
CREATE SCHEMA game;
CREATE TABLE game.rooms(room_id int,status text);
CREATE TABLE game.staging_acceptance_binding(room_id int,project_ref text);
CREATE TABLE game.leaderboard_archives(id int);
INSERT INTO game.rooms VALUES (1,'closed');
INSERT INTO game.staging_acceptance_binding VALUES (1,'tpwmcozkzlvolehozzri');
GRANT USAGE ON SCHEMA game TO rehearsal_installer;
GRANT SELECT ON game.rooms,game.staging_acceptance_binding,game.leaderboard_archives TO rehearsal_installer;
SET SESSION AUTHORIZATION rehearsal_installer;
SQL
 sed '/^[[:space:]]*$/d' "$sql"
 printf '\n\n'
 printf 'SELECT to_regnamespace('\''lucky_archive_rehearsal'\'') IS NULL AS rehearsal_rolled_back;\n\n'
} | "$bin/postgres" --single -D "$dir/db" -j postgres >"$dir/out" 2>&1
if grep -E '(ERROR|FATAL|PANIC):' "$dir/out"; then exit 1; fi
grep -F 'rehearsal_rolled_back = "t"' "$dir/out"
