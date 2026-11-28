-- PostgreSQL native proof only; NOT a hosted migration or authorization.
-- Uses the actual game room/turn schema. Does not grant mailbox/queue stores.
-- The pilot writer is completely separate from the probe and baseline writer.
CREATE ROLE lucky_p5_qa_write_lab NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
 NOREPLICATION NOINHERIT NOBYPASSRLS;
ALTER TABLE qa_p5_scope.binding ADD COLUMN roster text[] CHECK(cardinality(roster)=4);
GRANT USAGE ON SCHEMA qa_p5_scope,game TO lucky_p5_qa_write_lab;
GRANT SELECT ON qa_p5_scope.binding TO lucky_p5_qa_write_lab;
CREATE POLICY writer_binding_read ON qa_p5_scope.binding FOR SELECT TO lucky_p5_qa_write_lab USING(true);
GRANT SELECT,INSERT,UPDATE ON game.rooms TO lucky_p5_qa_write_lab;
GRANT SELECT,INSERT ON game.turn_receipts TO lucky_p5_qa_write_lab;
CREATE FUNCTION qa_p5_scope.in_room(rid uuid)
RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM qa_p5_scope.binding b WHERE b.room_id=rid AND b.roster IS NOT NULL
  AND b.cutoff_ms>extract(epoch FROM clock_timestamp())*1000)
$$;
CREATE FUNCTION qa_p5_scope.exact_scope(rid uuid, mode text, seats jsonb, state jsonb, st text)
RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
 SELECT mode='free' AND st IN ('playing','closed') AND state->>'mode'='free'
 AND state->'over'='false'::jsonb AND EXISTS (
  SELECT 1 FROM qa_p5_scope.binding b WHERE b.room_id=rid
   AND b.cutoff_ms>extract(epoch FROM clock_timestamp())*1000
   AND b.roster=(SELECT array_agg(s.v->>'uid' ORDER BY s.v->>'uid') FROM jsonb_array_elements(seats) s(v))
 )
$$;
REVOKE EXECUTE ON FUNCTION qa_p5_scope.in_room(uuid),qa_p5_scope.exact_scope(uuid,text,jsonb,jsonb,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION qa_p5_scope.in_room(uuid),qa_p5_scope.exact_scope(uuid,text,jsonb,jsonb,text) TO lucky_p5_qa_write_lab;
CREATE POLICY p5_room_read ON game.rooms FOR SELECT TO lucky_p5_qa_write_lab
 USING(qa_p5_scope.exact_scope(room_id,mode,seats,game_state,status));
CREATE POLICY p5_room_insert ON game.rooms FOR INSERT TO lucky_p5_qa_write_lab
 WITH CHECK(qa_p5_scope.exact_scope(room_id,mode,seats,game_state,status));
CREATE POLICY p5_room_update ON game.rooms FOR UPDATE TO lucky_p5_qa_write_lab
 USING(qa_p5_scope.exact_scope(room_id,mode,seats,game_state,status))
 WITH CHECK(qa_p5_scope.exact_scope(room_id,mode,seats,game_state,status));
CREATE POLICY p5_receipt_read ON game.turn_receipts FOR SELECT TO lucky_p5_qa_write_lab
 USING(qa_p5_scope.in_room(room_id));
CREATE POLICY p5_receipt_insert ON game.turn_receipts FOR INSERT TO lucky_p5_qa_write_lab
 WITH CHECK(qa_p5_scope.in_room(room_id) AND award_events='[]'::jsonb AND EXISTS(
  SELECT 1 FROM game.rooms r WHERE r.room_id=turn_receipts.room_id AND r.revision=turn_receipts.revision
   AND r.lease_epoch=turn_receipts.lease_epoch AND r.game_state=turn_receipts.game_state
   AND turn_receipts.actor_index<4));
-- No score/award permissions, no read of auth or other game tables,
-- no DELETE on game.rooms, no UPDATE/DELETE on receipts.
