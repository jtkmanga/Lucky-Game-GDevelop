-- Exact isolated staging rehearsal only. Do not apply before approval.
-- No change to live archives, account records, or existing application roles.
DO $target$
BEGIN
 IF NOT EXISTS(SELECT FROM game.staging_acceptance_binding b JOIN game.rooms r USING(room_id)
  WHERE b.project_ref='tpwmcozkzlvolehozzri' AND r.status='closed')
 OR EXISTS(SELECT FROM game.rooms WHERE status='playing')
 OR EXISTS(SELECT FROM game.leaderboard_archives)
 OR to_regnamespace('lucky_archive_read_pilot') IS NOT NULL
 OR EXISTS(SELECT FROM pg_roles WHERE rolname='lucky_archive_qa_reader_login')
 THEN RAISE EXCEPTION 'Unsafe isolated archive route rehearsal target'; END IF;
END
$target$;
CREATE ROLE lucky_archive_qa_reader_login LOGIN PASSWORD NULL
 NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
ALTER ROLE lucky_archive_qa_reader_login SET default_transaction_read_only=on;
CREATE SCHEMA lucky_archive_read_pilot;
REVOKE ALL ON SCHEMA lucky_archive_read_pilot FROM PUBLIC,anon,authenticated,lucky_game_runtime,lucky_game_server_login;
GRANT USAGE ON SCHEMA lucky_archive_read_pilot TO lucky_archive_qa_reader_login;
CREATE TABLE lucky_archive_read_pilot.leaderboard_archives(
 mode text PRIMARY KEY CHECK(mode IN ('free','vip')),
 period_start_ms bigint NOT NULL,
 period_end_ms bigint NOT NULL CHECK(period_end_ms>period_start_ms),
 snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot)='array')
);
ALTER TABLE lucky_archive_read_pilot.leaderboard_archives ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON lucky_archive_read_pilot.leaderboard_archives FROM PUBLIC,anon,authenticated,lucky_game_runtime,lucky_game_server_login;
GRANT SELECT ON lucky_archive_read_pilot.leaderboard_archives TO lucky_archive_qa_reader_login;
CREATE POLICY qa_read_fixtures ON lucky_archive_read_pilot.leaderboard_archives FOR SELECT
 TO lucky_archive_qa_reader_login USING (true);
WITH d AS (SELECT (statement_timestamp() AT TIME ZONE 'Asia/Bangkok')::date AS day),
 b AS (
 SELECT 'free'::text AS mode,day-extract(dow FROM day)::int AS ending,7 AS days,'30'::text AS points FROM d
 UNION ALL SELECT 'vip',day,1,'9' FROM d
)
INSERT INTO lucky_archive_read_pilot.leaderboard_archives
SELECT mode,
 (extract(epoch FROM ((ending-days)::timestamp AT TIME ZONE 'Asia/Bangkok'))*1000)::bigint,
 (extract(epoch FROM (ending::timestamp AT TIME ZONE 'Asia/Bangkok'))*1000)::bigint,
 jsonb_build_array(jsonb_build_array('🥇','👤','ผู้เล่น',points))
FROM b;
DO $acl$
BEGIN
 IF has_schema_privilege('lucky_archive_qa_reader_login','game','USAGE')
 OR has_schema_privilege('lucky_archive_qa_reader_login','auth','USAGE')
 OR has_schema_privilege('lucky_game_server_login','lucky_archive_read_pilot','USAGE')
 OR has_schema_privilege('anon','lucky_archive_read_pilot','USAGE')
 OR has_schema_privilege('authenticated','lucky_archive_read_pilot','USAGE')
 OR (SELECT count(*) FROM lucky_archive_read_pilot.leaderboard_archives)<>2
 THEN RAISE EXCEPTION 'Unexpected archive pilot permissions or fixture count'; END IF;
END
$acl$;
