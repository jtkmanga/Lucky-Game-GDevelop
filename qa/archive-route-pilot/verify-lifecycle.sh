#!/usr/bin/env bash
set -euo pipefail
bin=${1:?absolute PG17 bin path}
here=$(cd -- "$(dirname -- "$0")" && pwd)
[[ $bin == /* && $("$bin/postgres" --version) == 'postgres (PostgreSQL) 17.'* ]]
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
"$bin/initdb" -D "$dir/db" -A reject -U boot --no-locale -E UTF8 >/dev/null
{
 cat <<'SQL'
DO $$ DECLARE i int; BEGIN FOR i IN 1..10000 LOOP
 CREATE TABLE public.seed_pg_oid(n int);
 IF 'public.seed_pg_oid'::regclass::oid>=16384 THEN DROP TABLE public.seed_pg_oid; RETURN; END IF;
 DROP TABLE public.seed_pg_oid;
 END LOOP; RAISE EXCEPTION 'Expected normal PostgreSQL object OIDs'; END $$;
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
CREATE ROLE lucky_game_runtime NOLOGIN; CREATE ROLE lucky_game_server_login NOLOGIN;
CREATE ROLE installer LOGIN CREATEROLE NOINHERIT NOBYPASSRLS NOSUPERUSER;
GRANT CREATE ON DATABASE postgres TO installer;
CREATE SCHEMA game;
CREATE SCHEMA auth;
CREATE TABLE game.rooms(room_id int,status text);
CREATE TABLE game.staging_acceptance_binding(room_id int,project_ref text);
CREATE TABLE game.leaderboard_archives(id int);
CREATE TABLE game.orders(id int);
GRANT USAGE ON SCHEMA game TO lucky_game_server_login;
INSERT INTO game.rooms VALUES (1,'closed');
INSERT INTO game.staging_acceptance_binding VALUES (1,'tpwmcozkzlvolehozzri');
GRANT USAGE ON SCHEMA game TO installer;
GRANT SELECT ON game.rooms,game.staging_acceptance_binding,game.leaderboard_archives TO installer;
SET SESSION AUTHORIZATION installer;
BEGIN;
SQL
 sed '/^[[:space:]]*$/d' "$here/PREPARE_SYNTHETIC_READER.PROPOSAL.sql"
 cat <<'SQL'
COMMIT;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION lucky_game_server_login;
SET default_transaction_read_only=on;
DO $old_failure$
BEGIN
 BEGIN
  PERFORM has_any_column_privilege(current_user,'lucky_archive_read_pilot.leaderboard_archives','SELECT,INSERT,UPDATE');
  RAISE EXCEPTION 'Old preflight unexpectedly resolved private namespace';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $old_failure$;

SQL
 python3 - "$here/../../backend/railway/secure-server.cjs" <<'PYQUERY'
import re,sys
from pathlib import Path
s=Path(sys.argv[1]).read_text()
q=re.search(r'async function verifyEntitlementReader\(\).*?\.query\(`(.+?)`\)',s,re.S)
assert q, 'exact runtime query not found'
print(q.group(1)+';\n')
PYQUERY
 cat <<'SQL'
RESET default_transaction_read_only;

RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION lucky_archive_qa_reader_login;
DO $verify$
BEGIN
 IF NOT row_security_active('lucky_archive_read_pilot.leaderboard_archives'::regclass)
 OR (SELECT count(*) FROM lucky_archive_read_pilot.leaderboard_archives
     WHERE (mode='free' AND snapshot#>>'{0,3}'='30') OR (mode='vip' AND snapshot#>>'{0,3}'='9'))<>2
 THEN RAISE EXCEPTION 'Reader proof failed'; END IF;
 BEGIN
   UPDATE lucky_archive_read_pilot.leaderboard_archives SET snapshot='[]';
   RAISE EXCEPTION 'Reader can change fixture';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
   PERFORM * FROM game.leaderboard_archives;
   RAISE EXCEPTION 'Reader can read game archives';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $verify$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION installer;
BEGIN;
SQL
 sed '/^[[:space:]]*$/d' "$here/CLEANUP.PROPOSAL.sql"
 cat <<'SQL'
COMMIT;
SELECT to_regnamespace('lucky_archive_read_pilot') IS NULL
 AND NOT EXISTS(SELECT FROM pg_roles WHERE rolname='lucky_archive_qa_reader_login')
 AND NOT EXISTS(SELECT FROM game.leaderboard_archives) AS restored;
SQL
 printf '\n\n'
} | "$bin/postgres" --single -D "$dir/db" -j postgres >"$dir/out" 2>&1
if grep -E '(ERROR|FATAL|PANIC):' "$dir/out"; then exit 1; fi
grep -F 'safe = "t"' "$dir/out"
grep -F 'restored = "t"' "$dir/out"
