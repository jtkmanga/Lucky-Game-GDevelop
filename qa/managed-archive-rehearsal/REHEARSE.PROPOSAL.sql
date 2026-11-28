-- Rollback-only rehearsal for the approved isolated Supabase project.
-- The sole persistent effect of apply_migration is its provider history entry.
-- Read app metadata/active-state validation only; no app records are copied.
-- Uses a separate schema, NOLOGIN roles, synthetic records, and advisory keys.
DO $rehearsal$
DECLARE
 owner_name text := current_user;
 mode_name text;
 cur_day date;
 begin_day date;
 span_days int;
 bound_lo bigint;
 bound_hi bigint;
 ns int;
 key int;
 totals bigint[];
 safe jsonb := '[["🥇","👤","ผู้เล่น","30"],["🥈","👤","ผู้เล่น","9"]]'::jsonb;
 bad jsonb := '[["🥇","👤","fixture-private-label","30"]]'::jsonb;
 observed jsonb;
 n int;
BEGIN
 IF NOT EXISTS(SELECT FROM game.staging_acceptance_binding b JOIN game.rooms r USING(room_id)
      WHERE b.project_ref='tpwmcozkzlvolehozzri' AND r.status='closed')
 OR EXISTS(SELECT FROM game.rooms WHERE status='playing')
 OR EXISTS(SELECT FROM game.leaderboard_archives)
 OR to_regnamespace('lucky_archive_rehearsal') IS NOT NULL
 OR EXISTS(SELECT FROM pg_roles WHERE rolname IN ('lucky_arqa_closer','lucky_arqa_reader','lucky_arqa_aggregate'))
 THEN RAISE EXCEPTION 'Unsafe target or dirty archive rehearsal workspace'; END IF;

 BEGIN
  PERFORM set_config('lock_timeout','1500ms',true);
  CREATE SCHEMA lucky_archive_rehearsal;
  REVOKE ALL ON SCHEMA lucky_archive_rehearsal FROM PUBLIC;
  CREATE ROLE lucky_arqa_closer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOBYPASSRLS;
  CREATE ROLE lucky_arqa_reader NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOBYPASSRLS;
  CREATE ROLE lucky_arqa_aggregate NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOBYPASSRLS;
  EXECUTE format('GRANT lucky_arqa_closer,lucky_arqa_reader,lucky_arqa_aggregate TO %I WITH INHERIT FALSE, SET TRUE',owner_name);
  GRANT USAGE ON SCHEMA lucky_archive_rehearsal TO lucky_arqa_closer,lucky_arqa_reader,lucky_arqa_aggregate;
  GRANT CREATE ON SCHEMA lucky_archive_rehearsal TO lucky_arqa_aggregate;

  CREATE TABLE lucky_archive_rehearsal.players(uid int PRIMARY KEY, display_name text NOT NULL);
  CREATE TABLE lucky_archive_rehearsal.score_events(uid int NOT NULL, mode text NOT NULL, points int NOT NULL, created_at timestamptz NOT NULL);
  CREATE TABLE lucky_archive_rehearsal.archive_verified_epoch(mode text PRIMARY KEY, verified_from_ms bigint NOT NULL);
  CREATE TABLE lucky_archive_rehearsal.leaderboard_archives(mode text NOT NULL, period_start_ms bigint NOT NULL,
   period_end_ms bigint NOT NULL, snapshot jsonb NOT NULL, PRIMARY KEY(mode,period_start_ms));
  ALTER TABLE lucky_archive_rehearsal.players ENABLE ROW LEVEL SECURITY;
  ALTER TABLE lucky_archive_rehearsal.score_events ENABLE ROW LEVEL SECURITY;
  ALTER TABLE lucky_archive_rehearsal.archive_verified_epoch ENABLE ROW LEVEL SECURITY;
  ALTER TABLE lucky_archive_rehearsal.leaderboard_archives ENABLE ROW LEVEL SECURITY;
  GRANT SELECT(mode,verified_from_ms) ON lucky_archive_rehearsal.archive_verified_epoch TO lucky_arqa_closer,lucky_arqa_aggregate;
  GRANT SELECT(uid,points,mode,created_at) ON lucky_archive_rehearsal.score_events TO lucky_arqa_aggregate;
  GRANT SELECT(mode,period_start_ms,period_end_ms,snapshot) ON lucky_archive_rehearsal.leaderboard_archives TO lucky_arqa_closer,lucky_arqa_reader;
  GRANT INSERT(mode,period_start_ms,period_end_ms,snapshot) ON lucky_archive_rehearsal.leaderboard_archives TO lucky_arqa_closer;
  CREATE POLICY qa_archive_aggregate_scores ON lucky_archive_rehearsal.score_events FOR SELECT TO lucky_arqa_aggregate USING(true);
  CREATE POLICY qa_archive_aggregate_epochs ON lucky_archive_rehearsal.archive_verified_epoch FOR SELECT TO lucky_arqa_aggregate,lucky_arqa_closer USING(true);
  CREATE POLICY qa_archive_read ON lucky_archive_rehearsal.leaderboard_archives FOR SELECT TO lucky_arqa_reader,lucky_arqa_closer USING(true);
  CREATE POLICY qa_archive_append ON lucky_archive_rehearsal.leaderboard_archives FOR INSERT TO lucky_arqa_closer WITH CHECK(true);
  EXECUTE $ddl$
CREATE OR REPLACE FUNCTION lucky_archive_rehearsal.qa_require_archive_append() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $body$
DECLARE
 d date;
 current_start date;
 period_start date;
 period_end date;
 ns integer;
 days_in_period integer;
BEGIN
 IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Archive is append only'; END IF;
 IF NEW.period_start_ms NOT BETWEEN 946684800000 AND 253402214400000
 OR NEW.period_end_ms NOT BETWEEN 946684800000 AND 253402214400000 THEN
   RAISE EXCEPTION 'Archive catch-up outside closed bounds' USING ERRCODE='23514';
 END IF;
 d:=(statement_timestamp() AT TIME ZONE 'Asia/Bangkok')::date;
 period_start:=(to_timestamp(NEW.period_start_ms::double precision/1000)
    AT TIME ZONE 'Asia/Bangkok')::date;
 IF NEW.mode='free' THEN current_start:=d-extract(dow FROM d)::int;
   days_in_period:=7; ns:=1279739513;
   IF extract(dow FROM period_start)<>0 THEN
     RAISE EXCEPTION 'Archive catch-up outside closed bounds' USING ERRCODE='23514';
   END IF;
 ELSIF NEW.mode='vip' THEN current_start:=d; days_in_period:=1; ns:=1279739514;
 ELSE RAISE EXCEPTION 'Invalid archive mode' USING ERRCODE='23514'; END IF;
 period_end:=period_start+days_in_period;
 IF period_start<current_start-(7*days_in_period) OR period_end>current_start
 OR NEW.period_start_ms IS DISTINCT FROM
    (extract(epoch FROM (period_start::timestamp AT TIME ZONE 'Asia/Bangkok'))*1000)::bigint
 OR NEW.period_end_ms IS DISTINCT FROM
    (extract(epoch FROM (period_end::timestamp AT TIME ZONE 'Asia/Bangkok'))*1000)::bigint
 THEN RAISE EXCEPTION 'Archive catch-up outside closed bounds' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT FROM pg_locks WHERE locktype='advisory' AND granted AND pid=pg_backend_pid()
   AND mode='ExclusiveLock' AND objsubid=2 AND classid=ns::oid
   AND objid=(period_start-date '1970-01-01')::oid) THEN
   RAISE EXCEPTION 'Archive catch-up requires the exact exclusive period lock' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $body$;
$ddl$;
  EXECUTE $ddl$
CREATE FUNCTION lucky_archive_rehearsal.qa_require_verified_archive_epoch() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $body$
DECLARE first_ms bigint;
BEGIN
 SELECT verified_from_ms INTO first_ms FROM lucky_archive_rehearsal.archive_verified_epoch WHERE mode=NEW.mode;
 IF first_ms IS NULL OR NEW.period_start_ms < first_ms THEN
   RAISE EXCEPTION 'Archive period lacks verified coverage' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $body$;
REVOKE ALL ON FUNCTION lucky_archive_rehearsal.qa_require_verified_archive_epoch() FROM PUBLIC;
CREATE TRIGGER zz_qa_archive_verified_epoch BEFORE INSERT ON lucky_archive_rehearsal.leaderboard_archives
 FOR EACH ROW EXECUTE FUNCTION lucky_archive_rehearsal.qa_require_verified_archive_epoch();
ALTER TABLE lucky_archive_rehearsal.leaderboard_archives ENABLE ALWAYS TRIGGER zz_qa_archive_verified_epoch;
$ddl$;
  EXECUTE $ddl$
CREATE FUNCTION lucky_archive_rehearsal.qa_require_anonymous_archive_rows() RETURNS trigger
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
REVOKE ALL ON FUNCTION lucky_archive_rehearsal.qa_require_anonymous_archive_rows() FROM PUBLIC;
CREATE TRIGGER zzz_qa_archive_anonymous_rows BEFORE INSERT ON lucky_archive_rehearsal.leaderboard_archives
 FOR EACH ROW EXECUTE FUNCTION lucky_archive_rehearsal.qa_require_anonymous_archive_rows();
ALTER TABLE lucky_archive_rehearsal.leaderboard_archives ENABLE ALWAYS TRIGGER zzz_qa_archive_anonymous_rows;
$ddl$;

  CREATE TRIGGER qa_archive_insert BEFORE INSERT ON lucky_archive_rehearsal.leaderboard_archives
   FOR EACH ROW EXECUTE FUNCTION lucky_archive_rehearsal.qa_require_archive_append();
  CREATE TRIGGER qa_archive_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON lucky_archive_rehearsal.leaderboard_archives
   FOR EACH STATEMENT EXECUTE FUNCTION lucky_archive_rehearsal.qa_require_archive_append();
  ALTER TABLE lucky_archive_rehearsal.leaderboard_archives ENABLE ALWAYS TRIGGER qa_archive_insert;
  ALTER TABLE lucky_archive_rehearsal.leaderboard_archives ENABLE ALWAYS TRIGGER qa_archive_immutable;
  EXECUTE 'SET LOCAL ROLE lucky_arqa_aggregate';
  EXECUTE $ddl$
CREATE FUNCTION lucky_archive_rehearsal.qa_archive_ranked_totals(requested_mode text, lo bigint, hi bigint)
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
   open_day:=d-extract(dow FROM d)::int; span_days:=7; ns:=1279739513;
   IF extract(dow FROM s)<>0 THEN RAISE EXCEPTION 'Unknown archive aggregate scope' USING ERRCODE='23514'; END IF;
 ELSE open_day:=d; span_days:=1; ns:=1279739514; END IF;
 SELECT ep.verified_from_ms INTO first_ms FROM lucky_archive_rehearsal.archive_verified_epoch ep WHERE ep.mode=requested_mode;
 IF first_ms IS NULL OR lo<first_ms OR s<open_day-7*span_days OR s+span_days>open_day
 OR lo IS DISTINCT FROM (extract(epoch FROM (s::timestamp AT TIME ZONE 'Asia/Bangkok'))*1000)::bigint
 OR hi IS DISTINCT FROM (extract(epoch FROM ((s+span_days)::timestamp AT TIME ZONE 'Asia/Bangkok'))*1000)::bigint
 OR NOT EXISTS(SELECT FROM pg_locks WHERE locktype='advisory' AND granted AND pid=pg_backend_pid()
    AND mode='ExclusiveLock' AND objsubid=2 AND classid=ns::oid
    AND objid=(s-date '1970-01-01')::oid)
 THEN RAISE EXCEPTION 'Archive aggregate requires the exact verified closed-period lock' USING ERRCODE='23514'; END IF;
 IF NOT row_security_active('lucky_archive_rehearsal.score_events'::regclass)
 OR NOT EXISTS(SELECT FROM pg_policy p WHERE p.polrelid='lucky_archive_rehearsal.score_events'::regclass
   AND p.polname='qa_archive_aggregate_scores' AND p.polcmd='r' AND p.polpermissive
   AND p.polroles=ARRAY['lucky_arqa_aggregate'::regrole::oid]
   AND pg_get_expr(p.polqual,p.polrelid)='true')
 OR EXISTS (SELECT FROM pg_policy p WHERE p.polrelid='lucky_archive_rehearsal.score_events'::regclass
   AND p.polcmd IN ('r','*') AND NOT p.polpermissive)
 THEN RAISE EXCEPTION 'Archive aggregate cannot attest complete score visibility' USING ERRCODE='23514'; END IF;
 RETURN QUERY SELECT sum(e.points)::bigint AS total FROM lucky_archive_rehearsal.score_events e
 WHERE e.mode=requested_mode AND e.created_at>=to_timestamp(lo::double precision/1000)
 AND e.created_at<to_timestamp(hi::double precision/1000)
 GROUP BY e.uid ORDER BY total DESC,e.uid LIMIT 50;
END $body$;
$ddl$;

  REVOKE ALL ON FUNCTION lucky_archive_rehearsal.qa_archive_ranked_totals(text,bigint,bigint) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION lucky_archive_rehearsal.qa_archive_ranked_totals(text,bigint,bigint) TO lucky_arqa_closer;
  EXECUTE 'RESET ROLE';
  REVOKE CREATE ON SCHEMA lucky_archive_rehearsal FROM lucky_arqa_aggregate;

  INSERT INTO lucky_archive_rehearsal.players VALUES (1,'fixture-private-label'),(2,'fixture-private-other');
  FOREACH mode_name IN ARRAY ARRAY['free','vip'] LOOP
   cur_day:=(statement_timestamp() AT TIME ZONE 'Asia/Bangkok')::date;
   IF mode_name='free' THEN cur_day:=cur_day-extract(dow FROM cur_day)::int; span_days:=7; ns:=1279739513;
   ELSE span_days:=1; ns:=1279739514; END IF;
   -- Test the seventh closed period and remember the shortest verified boundary.
   begin_day:=cur_day-7*span_days;
   bound_lo:=(extract(epoch FROM (begin_day::timestamp AT TIME ZONE 'Asia/Bangkok'))*1000)::bigint;
   bound_hi:=(extract(epoch FROM ((begin_day+span_days)::timestamp AT TIME ZONE 'Asia/Bangkok'))*1000)::bigint;
   key:=begin_day-date '1970-01-01';
   INSERT INTO lucky_archive_rehearsal.archive_verified_epoch VALUES(mode_name,bound_lo);
   INSERT INTO lucky_archive_rehearsal.score_events VALUES
    (1,mode_name,20,to_timestamp(bound_lo::double precision/1000)),
    (1,mode_name,10,to_timestamp((bound_hi-1)::double precision/1000)),
    (2,mode_name,9,to_timestamp(bound_lo::double precision/1000)),
    (1,mode_name,999,to_timestamp(bound_hi::double precision/1000));

   EXECUTE 'SET LOCAL ROLE lucky_arqa_closer';
   BEGIN
    PERFORM display_name FROM lucky_archive_rehearsal.players;
    RAISE EXCEPTION 'Closer can read account details';
   EXCEPTION WHEN insufficient_privilege THEN NULL; END;
   BEGIN
    PERFORM uid FROM lucky_archive_rehearsal.score_events;
    RAISE EXCEPTION 'Closer can read ledger details';
   EXCEPTION WHEN insufficient_privilege THEN NULL; END;
   BEGIN
    PERFORM score FROM lucky_archive_rehearsal.qa_archive_ranked_totals(mode_name,bound_lo,bound_hi);
    RAISE EXCEPTION 'Unlocked aggregate accepted';
   EXCEPTION WHEN check_violation THEN NULL; END;
   IF NOT pg_try_advisory_xact_lock(ns,key) THEN RAISE EXCEPTION 'Fixture period lock busy'; END IF;
   SELECT array_agg(score ORDER BY score DESC) INTO totals
     FROM lucky_archive_rehearsal.qa_archive_ranked_totals(mode_name,bound_lo,bound_hi);
   IF totals IS DISTINCT FROM ARRAY[30,9]::bigint[] THEN RAISE EXCEPTION 'Wrong mode/bounds/aggregation'; END IF;
   BEGIN
    INSERT INTO lucky_archive_rehearsal.leaderboard_archives VALUES(mode_name,bound_lo,bound_hi,bad);
    RAISE EXCEPTION 'Account-like label accepted';
   EXCEPTION WHEN check_violation THEN NULL; END;
   INSERT INTO lucky_archive_rehearsal.leaderboard_archives VALUES(mode_name,bound_lo,bound_hi,safe);
   INSERT INTO lucky_archive_rehearsal.leaderboard_archives VALUES(mode_name,bound_lo,bound_hi,safe) ON CONFLICT DO NOTHING;
   GET DIAGNOSTICS n=ROW_COUNT;
   IF n<>0 THEN RAISE EXCEPTION 'Archive duplicated'; END IF;
   BEGIN
    UPDATE lucky_archive_rehearsal.leaderboard_archives SET snapshot='[]';
    RAISE EXCEPTION 'Closer could overwrite record';
   EXCEPTION WHEN insufficient_privilege THEN NULL; END;
   EXECUTE 'RESET ROLE';

   EXECUTE 'SET LOCAL ROLE lucky_arqa_reader';
   SELECT a.snapshot INTO STRICT observed FROM lucky_archive_rehearsal.leaderboard_archives a
     WHERE a.mode=mode_name AND a.period_start_ms=bound_lo;
   IF observed IS DISTINCT FROM safe THEN RAISE EXCEPTION 'Provisional snapshot readback mismatch'; END IF;
   BEGIN
    PERFORM score FROM lucky_archive_rehearsal.qa_archive_ranked_totals(mode_name,bound_lo,bound_hi);
    RAISE EXCEPTION 'Reader can execute closer aggregate';
   EXCEPTION WHEN insufficient_privilege THEN NULL; END;
   BEGIN
    PERFORM uid FROM lucky_archive_rehearsal.score_events;
    RAISE EXCEPTION 'Reader can access raw ledger';
   EXCEPTION WHEN insufficient_privilege THEN NULL; END;
   BEGIN
    UPDATE lucky_archive_rehearsal.leaderboard_archives SET snapshot='[]';
    RAISE EXCEPTION 'Reader could overwrite record';
   EXCEPTION WHEN insufficient_privilege THEN NULL; END;
   EXECUTE 'RESET ROLE';
  END LOOP;
  IF (SELECT count(*) FROM lucky_archive_rehearsal.leaderboard_archives)<>2 THEN
    RAISE EXCEPTION 'Expected two isolated mode-specific snapshots'; END IF;

  -- Only this sentinel means that every assertion ran. Its subtransaction
  -- rollback removes all scratch DDL, data, roles, memberships and xact locks.
  RAISE SQLSTATE 'P7QA1' USING MESSAGE='Discard fully validated synthetic archive rehearsal';
 EXCEPTION WHEN SQLSTATE 'P7QA1' THEN NULL;
 END;

 IF current_user<>owner_name OR to_regnamespace('lucky_archive_rehearsal') IS NOT NULL
 OR EXISTS(SELECT FROM pg_roles WHERE rolname IN ('lucky_arqa_closer','lucky_arqa_reader','lucky_arqa_aggregate'))
 OR EXISTS(SELECT FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid() AND classid IN (1279739513,1279739514))
 OR EXISTS(SELECT FROM game.leaderboard_archives)
 THEN RAISE EXCEPTION 'Rollback verification failed'; END IF;
END $rehearsal$;
