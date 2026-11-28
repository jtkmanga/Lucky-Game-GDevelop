-- Disposable PostgreSQL lab only; not deployable. Requires separate epoch guard.
BEGIN;
DO $guard$
BEGIN
 IF current_database() <> 'lucky_qa_award_period'
 OR current_setting('lucky.disposable_append_qa',true) IS DISTINCT FROM 'on'
 OR inet_server_addr() IS NOT NULL
 OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='game.leaderboard_archives'::regclass
   AND tgname='zz_qa_archive_verified_epoch' AND tgenabled='A')
 OR EXISTS (SELECT FROM game.leaderboard_archives)
 THEN RAISE EXCEPTION 'Expected empty disposable epoch-guarded archive lab'; END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION game.qa_require_archive_append() RETURNS trigger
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
   days_in_period:=7; ns:=1279739393;
   IF extract(dow FROM period_start)<>0 THEN
     RAISE EXCEPTION 'Archive catch-up outside closed bounds' USING ERRCODE='23514';
   END IF;
 ELSIF NEW.mode='vip' THEN current_start:=d; days_in_period:=1; ns:=1279739394;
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
COMMIT;
