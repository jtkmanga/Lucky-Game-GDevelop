-- Rehearsal overlay, disposable fixture database only.
BEGIN;
DO $guard$
BEGIN
 IF current_database() <> 'lucky_qa_award_period'
 OR current_setting('lucky.disposable_append_qa',true) IS DISTINCT FROM 'on'
 OR inet_server_addr() IS NOT NULL
 OR to_regclass('game.archive_verified_epoch') IS NULL
 OR EXISTS(SELECT FROM game.leaderboard_archives)
 THEN RAISE EXCEPTION 'Expected empty disposable role rehearsal'; END IF;
END $guard$;
REVOKE SELECT (uid,display_name) ON game.players FROM lucky_qa_archive_writer;
REVOKE SELECT (uid,points,mode,created_at) ON game.score_events FROM lucky_qa_archive_writer;
DROP POLICY qa_archive_players ON game.players;
DROP POLICY qa_archive_scores ON game.score_events;

CREATE ROLE lucky_qa_archive_aggregate NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE
 NOCREATEDB NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA game TO lucky_qa_archive_aggregate;
GRANT SELECT (uid,points,mode,created_at) ON game.score_events TO lucky_qa_archive_aggregate;
GRANT SELECT (mode,verified_from_ms) ON game.archive_verified_epoch TO lucky_qa_archive_aggregate;
CREATE POLICY qa_archive_aggregate_scores ON game.score_events FOR SELECT
 TO lucky_qa_archive_aggregate USING(true);
CREATE POLICY qa_archive_aggregate_epochs ON game.archive_verified_epoch FOR SELECT
 TO lucky_qa_archive_aggregate USING(true);

CREATE FUNCTION game.qa_archive_ranked_totals(requested_mode text, lo bigint, hi bigint)
RETURNS TABLE(score bigint)
LANGUAGE plpgsql SECURITY DEFINER VOLATILE SET search_path=pg_catalog,pg_temp
SET row_security=on AS $body$
DECLARE d date; s date; open_day date; span_days integer; ns integer; first_ms bigint;
BEGIN
 IF requested_mode IS NULL OR requested_mode NOT IN ('free','vip')
 OR lo IS NULL OR hi IS NULL OR lo NOT BETWEEN 946684800000 AND 253402214400000
 OR hi NOT BETWEEN 946684800000 AND 253402214400000 THEN
  RAISE EXCEPTION 'Unknown archive aggregate scope' USING ERRCODE='23514';
 END IF;
 d := (statement_timestamp() AT TIME ZONE 'Asia/Bangkok')::date;
 s := (to_timestamp(lo::double precision/1000) AT TIME ZONE 'Asia/Bangkok')::date;
 IF requested_mode='free' THEN
   open_day:=d-extract(dow FROM d)::int; span_days:=7; ns:=1279739393;
   IF extract(dow FROM s)<>0 THEN RAISE EXCEPTION 'Unknown archive aggregate scope' USING ERRCODE='23514'; END IF;
 ELSE open_day:=d; span_days:=1; ns:=1279739394; END IF;
 SELECT ep.verified_from_ms INTO first_ms FROM game.archive_verified_epoch ep WHERE ep.mode=requested_mode;
 IF first_ms IS NULL OR lo<first_ms OR s<open_day-7*span_days OR s+span_days>open_day
 OR lo IS DISTINCT FROM (extract(epoch FROM (s::timestamp AT TIME ZONE 'Asia/Bangkok'))*1000)::bigint
 OR hi IS DISTINCT FROM (extract(epoch FROM ((s+span_days)::timestamp AT TIME ZONE 'Asia/Bangkok'))*1000)::bigint
 OR NOT EXISTS(SELECT FROM pg_locks WHERE locktype='advisory' AND granted AND pid=pg_backend_pid()
    AND mode='ExclusiveLock' AND objsubid=2 AND classid=ns::oid
    AND objid=(s-date '1970-01-01')::oid)
 THEN RAISE EXCEPTION 'Archive aggregate requires the exact verified closed-period lock' USING ERRCODE='23514'; END IF;
 IF NOT row_security_active('game.score_events'::regclass)
 OR NOT EXISTS(SELECT FROM pg_policy p WHERE p.polrelid='game.score_events'::regclass
   AND p.polname='qa_archive_aggregate_scores' AND p.polcmd='r' AND p.polpermissive
   AND p.polroles=ARRAY['lucky_qa_archive_aggregate'::regrole::oid]
   AND pg_get_expr(p.polqual,p.polrelid)='true')
 OR EXISTS (SELECT FROM pg_policy p WHERE p.polrelid='game.score_events'::regclass
   AND p.polcmd IN ('r','*') AND NOT p.polpermissive)
 THEN RAISE EXCEPTION 'Archive aggregate cannot attest complete score visibility' USING ERRCODE='23514'; END IF;
 RETURN QUERY SELECT sum(e.points)::bigint AS total FROM game.score_events e
 WHERE e.mode=requested_mode AND e.created_at>=to_timestamp(lo::double precision/1000)
 AND e.created_at<to_timestamp(hi::double precision/1000)
 GROUP BY e.uid ORDER BY total DESC,e.uid LIMIT 50;
END $body$;
ALTER FUNCTION game.qa_archive_ranked_totals(text,bigint,bigint) OWNER TO lucky_qa_archive_aggregate;
REVOKE ALL ON FUNCTION game.qa_archive_ranked_totals(text,bigint,bigint)
 FROM PUBLIC,anon,authenticated,lucky_game_server_login,lucky_game_runtime,lucky_qa_archive_reader;
GRANT EXECUTE ON FUNCTION game.qa_archive_ranked_totals(text,bigint,bigint) TO lucky_qa_archive_writer;

-- Protect stored payload too: neither the trusted closer nor a provider
-- cleanup path can put names/account fields in the provisional snapshot.
CREATE FUNCTION game.qa_require_anonymous_archive_rows() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $rows$
DECLARE cell jsonb; pos bigint; points_text text; current_points numeric; last_points numeric;
BEGIN
 IF jsonb_typeof(NEW.snapshot) IS DISTINCT FROM 'array' THEN
   RAISE EXCEPTION 'Archive snapshot is not an anonymous rank list' USING ERRCODE='23514';
 END IF;
 IF jsonb_array_length(NEW.snapshot)>50 THEN
   RAISE EXCEPTION 'Archive snapshot is not an anonymous rank list' USING ERRCODE='23514';
 END IF;
 FOR cell,pos IN SELECT value, ordinality FROM jsonb_array_elements(NEW.snapshot) WITH ORDINALITY LOOP
  IF jsonb_typeof(cell) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Archive snapshot is not an anonymous rank list' USING ERRCODE='23514';
  END IF;
  IF jsonb_array_length(cell)<>4 OR jsonb_typeof(cell->0) IS DISTINCT FROM 'string'
  OR jsonb_typeof(cell->1) IS DISTINCT FROM 'string' OR jsonb_typeof(cell->2) IS DISTINCT FROM 'string'
  OR jsonb_typeof(cell->3) IS DISTINCT FROM 'string'
  OR cell->>0 IS DISTINCT FROM (CASE pos WHEN 1 THEN '🥇' WHEN 2 THEN '🥈' WHEN 3 THEN '🥉' ELSE pos::text END)
  OR cell->>1 IS DISTINCT FROM '👤' OR cell->>2 IS DISTINCT FROM 'ผู้เล่น' THEN
    RAISE EXCEPTION 'Archive snapshot is not an anonymous rank list' USING ERRCODE='23514';
  END IF;
  points_text:=cell->>3;
  IF points_text !~ '^(0|[1-9][0-9]{0,18})$' THEN
    RAISE EXCEPTION 'Archive snapshot has an invalid score' USING ERRCODE='23514';
  END IF;
  current_points:=points_text::numeric;
  IF current_points>9223372036854775807 OR current_points>last_points THEN
    RAISE EXCEPTION 'Archive snapshot has an invalid score order or range' USING ERRCODE='23514';
  END IF;
  last_points:=current_points;
 END LOOP;
 RETURN NEW;
END $rows$;
REVOKE ALL ON FUNCTION game.qa_require_anonymous_archive_rows() FROM PUBLIC;
CREATE TRIGGER zzz_qa_archive_anonymous_rows BEFORE INSERT ON game.leaderboard_archives
 FOR EACH ROW EXECUTE FUNCTION game.qa_require_anonymous_archive_rows();
ALTER TABLE game.leaderboard_archives ENABLE ALWAYS TRIGGER zzz_qa_archive_anonymous_rows;
COMMIT;
