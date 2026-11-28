-- NOT applied. Explicit transaction only, separately approved after Railway
-- runtime rollback. Operator supplies exact transaction-local lucky.p5_bind
-- and lucky.p5_room values. First retire the login out of band (NOLOGIN,
-- PASSWORD NULL) and drain its connections. No broad cleanup or CASCADE.
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='15s';
DO $cleanup$
DECLARE
 b uuid := current_setting('lucky.p5_bind')::uuid;
 rid uuid := current_setting('lucky.p5_room')::uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(451750,1290);
 LOCK TABLE game.rooms IN SHARE ROW EXCLUSIVE MODE;
 IF NOT EXISTS(SELECT FROM qa_p5_scope.binding
   WHERE project_ref='tpwmcozkzlvolehozzri' AND binding_id=b AND room_id=rid)
 OR NOT EXISTS(SELECT FROM game.staging_acceptance_binding o JOIN game.rooms r USING(room_id)
   WHERE o.project_ref='tpwmcozkzlvolehozzri' AND r.status='closed')
 OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname='lucky_p5_qa_write_lab' AND NOT rolcanlogin)
 OR EXISTS(SELECT FROM pg_stat_activity WHERE usename='lucky_p5_qa_write_lab')
 OR EXISTS(SELECT FROM game.score_events WHERE game_id=rid)
 OR EXISTS(SELECT FROM qa_durable_match.seats WHERE room_id<>rid)
 OR EXISTS(SELECT FROM qa_roll_relay.commands WHERE room_id<>rid)
 OR EXISTS(SELECT FROM qa_roll_relay.connections WHERE room_id<>rid)
 OR EXISTS(SELECT FROM qa_durable_match.waiting w
   WHERE NOT EXISTS(SELECT FROM qa_p5_scope.binding p WHERE p.binding_id=b AND w.uid::text=ANY(p.roster)))
 THEN RAISE EXCEPTION 'P5 cleanup guard refused this database or scope'; END IF;
 IF EXISTS(
   SELECT FROM game.rooms r JOIN qa_p5_scope.binding p ON p.room_id=r.room_id
    WHERE r.room_id=rid AND (r.mode<>'free' OR r.status NOT IN ('playing','closed') OR
     (SELECT array_agg(s->>'uid' ORDER BY s->>'uid') FROM jsonb_array_elements(r.seats) s)
      IS DISTINCT FROM p.roster)) THEN
   RAISE EXCEPTION 'P5 room identity drift'; END IF;
 DELETE FROM qa_roll_relay.commands WHERE room_id=rid;
 DELETE FROM qa_roll_relay.connections WHERE room_id=rid;
 DELETE FROM qa_durable_match.seats WHERE room_id=rid;
 DELETE FROM game.turn_receipts WHERE room_id=rid;
 DELETE FROM game.rooms WHERE room_id=rid;
END $cleanup$;

DROP POLICY p5_players_read ON game.players;
DROP POLICY p5_room_read ON game.rooms;
DROP POLICY p5_room_insert ON game.rooms;
DROP POLICY p5_room_update ON game.rooms;
DROP POLICY p5_receipt_read ON game.turn_receipts;
DROP POLICY p5_receipt_insert ON game.turn_receipts;
DROP TABLE qa_roll_relay.commands,qa_roll_relay.connections;
DROP SCHEMA qa_roll_relay;
DROP TABLE qa_durable_match.seats,qa_durable_match.waiting;
DROP SCHEMA qa_durable_match;
DROP FUNCTION qa_p5_scope.live_uid(uuid),qa_p5_scope.in_room(uuid),qa_p5_scope.exact_scope(uuid,text,jsonb,jsonb,text);
DROP TABLE qa_p5_scope.binding;
DROP SCHEMA qa_p5_scope;
REVOKE SELECT(uid,display_name) ON game.players FROM lucky_p5_qa_write_lab;
REVOKE SELECT,INSERT,UPDATE ON game.rooms FROM lucky_p5_qa_write_lab;
REVOKE SELECT,INSERT ON game.turn_receipts FROM lucky_p5_qa_write_lab;
REVOKE USAGE ON SCHEMA game FROM lucky_p5_qa_write_lab;
DROP ROLE lucky_p5_qa_write_lab;
