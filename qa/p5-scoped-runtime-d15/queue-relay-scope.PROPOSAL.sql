-- Disposable rehearsal only: no hosted authorization or migration.
CREATE FUNCTION qa_p5_scope.live_uid(p_uid uuid)
RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM qa_p5_scope.binding WHERE p_uid::text=ANY(roster)
  AND cutoff_ms>extract(epoch FROM clock_timestamp())*1000)
$$;
REVOKE EXECUTE ON FUNCTION qa_p5_scope.live_uid(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION qa_p5_scope.live_uid(uuid) TO lucky_p5_qa_write_lab;

GRANT SELECT(uid,display_name) ON game.players TO lucky_p5_qa_write_lab;
CREATE POLICY p5_players_read ON game.players FOR SELECT TO lucky_p5_qa_write_lab USING(qa_p5_scope.live_uid(uid));
GRANT USAGE ON SCHEMA qa_durable_match,qa_roll_relay TO lucky_p5_qa_write_lab;
GRANT USAGE ON SEQUENCE qa_durable_match.waiting_position_seq TO lucky_p5_qa_write_lab;
GRANT SELECT,INSERT,UPDATE,DELETE ON qa_durable_match.waiting TO lucky_p5_qa_write_lab;
GRANT SELECT,INSERT,DELETE ON qa_durable_match.seats TO lucky_p5_qa_write_lab;
GRANT SELECT,INSERT,UPDATE,DELETE ON qa_roll_relay.connections TO lucky_p5_qa_write_lab;
GRANT SELECT,INSERT,DELETE ON qa_roll_relay.commands TO lucky_p5_qa_write_lab;

CREATE POLICY p5_queue_exact ON qa_durable_match.waiting TO lucky_p5_qa_write_lab
 USING(mode='free' AND qa_p5_scope.live_uid(uid))
 WITH CHECK(mode='free' AND qa_p5_scope.live_uid(uid));
CREATE POLICY p5_seat_exact ON qa_durable_match.seats TO lucky_p5_qa_write_lab
 USING(qa_p5_scope.in_room(room_id) AND qa_p5_scope.live_uid(uid))
 WITH CHECK(qa_p5_scope.in_room(room_id) AND qa_p5_scope.live_uid(uid) AND generation IS NOT NULL
 AND EXISTS(SELECT FROM game.rooms r WHERE r.room_id=seats.room_id AND r.seats->seats.seat->>'uid'=seats.uid::text));
CREATE POLICY p5_connection_exact ON qa_roll_relay.connections TO lucky_p5_qa_write_lab
 USING(qa_p5_scope.in_room(room_id) AND qa_p5_scope.live_uid(uid))
 WITH CHECK(qa_p5_scope.in_room(room_id) AND qa_p5_scope.live_uid(uid));
CREATE POLICY p5_command_exact ON qa_roll_relay.commands TO lucky_p5_qa_write_lab
 USING(qa_p5_scope.in_room(room_id) AND qa_p5_scope.live_uid(uid))
 WITH CHECK(qa_p5_scope.in_room(room_id) AND qa_p5_scope.live_uid(uid)
 AND EXISTS(SELECT FROM qa_roll_relay.connections c WHERE c.room_id=commands.room_id
  AND c.uid=commands.uid AND c.generation=commands.generation)
 AND EXISTS(SELECT FROM game.rooms r WHERE r.room_id=commands.room_id AND r.status='playing'
  AND r.lease_epoch=commands.lease_epoch AND r.lease_owner=commands.owner_id AND r.revision=commands.revision
  AND r.lease_until>clock_timestamp() AND r.deadline_ms>extract(epoch FROM clock_timestamp())*1000
  AND r.seats->(r.game_state->>'current')::int->>'uid'=commands.uid::text));
