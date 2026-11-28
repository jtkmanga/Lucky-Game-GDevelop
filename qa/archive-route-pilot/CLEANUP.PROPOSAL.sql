-- Review from exact isolated staging only after verified runtime rollback.
-- Reject missing/mismatched objects or absent scope; never CASCADE.
DO $cleanup$
BEGIN
 IF NOT EXISTS(SELECT FROM game.staging_acceptance_binding b JOIN game.rooms r USING(room_id)
  WHERE b.project_ref='tpwmcozkzlvolehozzri' AND r.status='closed')
 OR EXISTS(SELECT FROM game.rooms WHERE status='playing')
 OR EXISTS(SELECT FROM game.leaderboard_archives)
 OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname='lucky_archive_qa_reader_login')
 OR to_regclass('lucky_archive_read_pilot.leaderboard_archives') IS NULL
 OR (SELECT count(*) FROM lucky_archive_read_pilot.leaderboard_archives)<>2
 THEN RAISE EXCEPTION 'Refuse ambiguous archive route cleanup'; END IF;

 -- Remove only the rehearsed two-row fixture and role. RESTRICT is default.
 DROP TABLE lucky_archive_read_pilot.leaderboard_archives;
 DROP SCHEMA lucky_archive_read_pilot;
 DROP ROLE lucky_archive_qa_reader_login;
END
$cleanup$;
