-- REVIEW ONLY: use on isolated Lucky Game Staging with an idle fixed-room binding.
-- Run in one transaction using the restricted migration owner; no closer/reader is enabled.
DO $preflight$
BEGIN
 IF NOT EXISTS (
   SELECT FROM game.staging_acceptance_binding b JOIN game.rooms r USING(room_id)
   WHERE b.project_ref='tpwmcozkzlvolehozzri' AND r.status='closed'
 ) OR EXISTS (SELECT FROM game.rooms WHERE status='playing')
 OR EXISTS (SELECT FROM game.leaderboard_archives)
 OR EXISTS (SELECT FROM pg_roles WHERE rolname='lucky_archive_period_probe')
 OR to_regprocedure('game.award_period_is_open(text,bigint,bigint)') IS NOT NULL
 OR to_regprocedure('game.require_score_period_fence()') IS NOT NULL
 OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='game.leaderboard_archives'::regclass)
 OR has_any_column_privilege('lucky_game_server_login','game.leaderboard_archives','SELECT,INSERT,UPDATE') THEN
   RAISE EXCEPTION 'Expected a clean, isolated and idle writer-only staging binding';
 END IF;
END
$preflight$;
CREATE ROLE lucky_archive_period_probe NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
 NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT lucky_archive_period_probe TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA game TO lucky_archive_period_probe;
GRANT SELECT (mode,period_start_ms,period_end_ms) ON game.leaderboard_archives
 TO lucky_archive_period_probe;
CREATE POLICY lucky_archive_period_probe_select ON game.leaderboard_archives
 FOR SELECT TO lucky_archive_period_probe USING (true);

SET LOCAL ROLE lucky_archive_period_probe;
CREATE FUNCTION game.award_period_is_open(
  requested_mode text, requested_start bigint, requested_end bigint
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET row_security = on
AS $open$
DECLARE
  day_local date := (transaction_timestamp() AT TIME ZONE 'Asia/Bangkok')::date;
  start_day date;
  end_day date;
  period_key integer;
  namespace_key integer;
  archive_oid oid := 'game.leaderboard_archives'::regclass;
  probe_oid oid := 'lucky_archive_period_probe'::regrole;
BEGIN
  IF session_user <> 'lucky_game_server_login'
     OR requested_mode IS NULL OR requested_mode NOT IN ('free','vip')
     OR requested_start IS NULL OR requested_end IS NULL THEN
    RETURN false;
  END IF;
  IF requested_mode = 'free' THEN
    start_day := day_local-extract(dow FROM day_local)::int;
    end_day := start_day+7;
    namespace_key := 1279739393;
  ELSE
    start_day := day_local;
    end_day := start_day+1;
    namespace_key := 1279739394;
  END IF;
  period_key := start_day-date '1970-01-01';
  IF period_key < 0 OR
     requested_start <> (extract(epoch FROM (start_day::timestamp AT TIME ZONE 'Asia/Bangkok'))*1000)::bigint OR
     requested_end <> (extract(epoch FROM (end_day::timestamp AT TIME ZONE 'Asia/Bangkok'))*1000)::bigint
     OR NOT EXISTS (
       SELECT FROM pg_catalog.pg_locks AS l WHERE l.locktype='advisory'
         AND l.pid=pg_backend_pid() AND l.granted AND l.mode='ShareLock'
         AND l.objsubid=2 AND l.classid=namespace_key::oid AND l.objid=period_key::oid
     ) THEN RETURN false; END IF;
  -- Take the normal relation read lock before inspecting visibility metadata.
  -- No write or snapshot-column privilege is granted to the predicate owner.
  PERFORM mode FROM game.leaderboard_archives WHERE false;
  IF NOT row_security_active(archive_oid)
     OR NOT EXISTS (
       SELECT FROM pg_catalog.pg_policy p WHERE p.polrelid=archive_oid
         AND p.polname='lucky_archive_period_probe_select' AND p.polcmd='r'
         AND p.polpermissive AND p.polroles=ARRAY[probe_oid]
         AND pg_catalog.pg_get_expr(p.polqual,p.polrelid)='true'
     )
     OR EXISTS (
       SELECT FROM pg_catalog.pg_policy p WHERE p.polrelid=archive_oid
         AND p.polcmd IN ('r','*') AND NOT p.polpermissive
     ) THEN RETURN false; END IF;
  -- A canonical closed row or any overlapping historical row is a stop,
  -- even if preexisting bounds disagree. See no snapshot or player data.
  RETURN NOT EXISTS (
    SELECT FROM game.leaderboard_archives a WHERE a.mode=requested_mode
      AND a.period_start_ms<requested_end AND a.period_end_ms>requested_start
  );
END
$open$;
REVOKE ALL ON FUNCTION game.award_period_is_open(text,bigint,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION game.award_period_is_open(text,bigint,bigint) TO lucky_game_runtime;
RESET ROLE;
REVOKE CREATE ON SCHEMA game FROM lucky_archive_period_probe;
GRANT lucky_archive_period_probe TO CURRENT_USER WITH INHERIT FALSE, SET FALSE;

CREATE FUNCTION game.require_score_period_fence() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $check$
DECLARE
 local_day date := (transaction_timestamp() AT TIME ZONE 'Asia/Bangkok')::date;
 first_day date;
 past_end date;
BEGIN
 -- Includes admin/repair inserts: they need a separately reviewed future
 -- correction workflow, never a broad exception to the completeness contract.
 IF NEW.created_at IS DISTINCT FROM transaction_timestamp() THEN
   RAISE EXCEPTION 'Score timestamp must match the awarding transaction'
   USING ERRCODE='23514';
 END IF;
 IF NEW.mode='free' THEN
   first_day:=local_day-extract(dow FROM local_day)::int;
   past_end:=first_day+7;
 ELSIF NEW.mode='vip' THEN
   first_day:=local_day;
   past_end:=first_day+1;
 ELSE
   RAISE EXCEPTION 'Score mode must be Free or VIP' USING ERRCODE='23514';
 END IF;
 IF game.award_period_is_open(NEW.mode,
     (extract(epoch FROM (first_day::timestamp AT TIME ZONE 'Asia/Bangkok'))*1000)::bigint,
     (extract(epoch FROM (past_end::timestamp AT TIME ZONE 'Asia/Bangkok'))*1000)::bigint)
     IS DISTINCT FROM TRUE THEN
   RAISE EXCEPTION 'Score period missing lock or cannot accept awards' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END
$check$;
REVOKE ALL ON FUNCTION game.require_score_period_fence() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER require_score_period BEFORE INSERT ON game.score_events
 FOR EACH ROW EXECUTE FUNCTION game.require_score_period_fence();
ALTER TABLE game.score_events ENABLE ALWAYS TRIGGER require_score_period;

DO $validation$
BEGIN
 IF NOT has_function_privilege('lucky_game_server_login','game.award_period_is_open(text,bigint,bigint)','EXECUTE')
 OR has_function_privilege('anon','game.award_period_is_open(text,bigint,bigint)','EXECUTE')
 OR has_function_privilege('authenticated','game.award_period_is_open(text,bigint,bigint)','EXECUTE')
 OR has_schema_privilege('lucky_archive_period_probe','game','CREATE')
 OR has_column_privilege('lucky_archive_period_probe','game.leaderboard_archives','snapshot','SELECT')
 OR pg_has_role(current_user,'lucky_archive_period_probe','SET') THEN
   RAISE EXCEPTION 'Unexpected archive preflight permissions';
 END IF;
END
$validation$;
