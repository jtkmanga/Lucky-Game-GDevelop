-- Disposable lab overlay only. Not a managed migration. No auto-attestation.
BEGIN;
DO $guard$
BEGIN
 IF current_database() <> 'lucky_qa_award_period'
    OR current_setting('lucky.disposable_append_qa',true) IS DISTINCT FROM 'on'
    OR inet_server_addr() IS NOT NULL
    OR to_regprocedure('game.qa_require_archive_append()') IS NULL
    OR EXISTS(SELECT FROM game.leaderboard_archives)
 THEN RAISE EXCEPTION 'Expected an empty disposable archive lab'; END IF;
END
$guard$;

CREATE TABLE game.archive_verified_epoch (
 mode text PRIMARY KEY CHECK (mode IN ('free','vip')),
 verified_from_ms bigint NOT NULL
  CHECK (verified_from_ms BETWEEN 946684800000 AND 253402214400000),
 CHECK ((verified_from_ms+25200000) % 86400000=0),
 -- 1970-01-01 was Thursday; Sunday appears three days into that local epoch.
 CHECK (mode<>'free' OR (((verified_from_ms+25200000)/86400000)-3) % 7=0)
);
ALTER TABLE game.archive_verified_epoch ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON game.archive_verified_epoch FROM PUBLIC,anon,authenticated,
 lucky_qa_archive_reader,lucky_game_server_login,lucky_game_runtime,lucky_qa_archive_writer;
GRANT SELECT (mode,verified_from_ms) ON game.archive_verified_epoch TO lucky_qa_archive_writer;
CREATE POLICY qa_archive_epoch_read ON game.archive_verified_epoch
 FOR SELECT TO lucky_qa_archive_writer USING (true);

CREATE FUNCTION game.qa_archive_epoch_is_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $body$
BEGIN
 RAISE EXCEPTION 'Archive verified epoch is immutable';
END $body$;
REVOKE ALL ON FUNCTION game.qa_archive_epoch_is_immutable() FROM PUBLIC;
CREATE TRIGGER qa_archive_epoch_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
 ON game.archive_verified_epoch FOR EACH STATEMENT
 EXECUTE FUNCTION game.qa_archive_epoch_is_immutable();
ALTER TABLE game.archive_verified_epoch ENABLE ALWAYS TRIGGER qa_archive_epoch_immutable;

-- Existing INSERT guard still verifies the exact calendar bounds and lock.
-- The second guard independently forbids archival writes of pre-epoch windows.
CREATE FUNCTION game.qa_require_verified_archive_epoch() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $body$
DECLARE first_ms bigint;
BEGIN
 SELECT verified_from_ms INTO first_ms FROM game.archive_verified_epoch WHERE mode=NEW.mode;
 IF first_ms IS NULL OR NEW.period_start_ms < first_ms THEN
   RAISE EXCEPTION 'Archive period lacks verified coverage' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $body$;
REVOKE ALL ON FUNCTION game.qa_require_verified_archive_epoch() FROM PUBLIC;
CREATE TRIGGER zz_qa_archive_verified_epoch BEFORE INSERT ON game.leaderboard_archives
 FOR EACH ROW EXECUTE FUNCTION game.qa_require_verified_archive_epoch();
ALTER TABLE game.leaderboard_archives ENABLE ALWAYS TRIGGER zz_qa_archive_verified_epoch;
COMMIT;
