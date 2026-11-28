-- Local fixture: body copied from managed VIP gate; managed guard and probe deliberately omitted.
BEGIN;
CREATE ROLE lucky_vip_pair_guard NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOBYPASSRLS NOINHERIT;
GRANT lucky_vip_pair_guard TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA game TO lucky_vip_pair_guard;
GRANT SELECT (uid, status, expires_at), UPDATE (updated_at)
  ON game.vip_entitlements TO lucky_vip_pair_guard;
CREATE POLICY vip_guard_read ON game.vip_entitlements
  FOR SELECT TO lucky_vip_pair_guard USING (true);
CREATE POLICY vip_guard_lock ON game.vip_entitlements
  FOR UPDATE TO lucky_vip_pair_guard USING (true) WITH CHECK (false);
CREATE POLICY vip_guard_deny_write ON game.vip_entitlements AS RESTRICTIVE
  FOR UPDATE TO lucky_vip_pair_guard USING (true) WITH CHECK (false);

SET LOCAL ROLE lucky_vip_pair_guard;

CREATE FUNCTION game.lock_vip_pair(first_uid uuid, second_uid uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $body$
DECLARE
  seat record;
  locked_count integer := 0;
  eligible boolean := true;
  earliest timestamptz;
BEGIN
  IF first_uid IS NULL OR second_uid IS NULL OR first_uid = second_uid THEN
    RETURN false;
  END IF;
  FOR seat IN
    SELECT e.status, e.expires_at FROM game.vip_entitlements AS e
    WHERE e.uid IN (first_uid, second_uid)
    ORDER BY e.uid FOR SHARE OF e
  LOOP
    locked_count := locked_count + 1;
    eligible := eligible AND seat.status = 'active' AND isfinite(seat.expires_at);
    earliest := least(earliest, seat.expires_at);
  END LOOP;
  RETURN locked_count = 2 AND eligible AND earliest > clock_timestamp();
END
$body$;

REVOKE ALL ON FUNCTION game.lock_vip_pair(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION game.lock_vip_pair(uuid,uuid) TO lucky_game_server_login;
RESET ROLE;

REVOKE CREATE ON SCHEMA game FROM lucky_vip_pair_guard;
COMMIT;
