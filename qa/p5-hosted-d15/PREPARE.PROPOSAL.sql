-- NOT applied. Run only in a separately approved explicit transaction.
-- Operator sets transaction-local lucky.p5_bind, lucky.p5_room, lucky.p5_roster
-- (comma-separated verified UUIDs), and lucky.p5_cutoff (epoch milliseconds).
-- No credentials and no updates to historical data.
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='15s';
DO $guard$
DECLARE
 b uuid := current_setting('lucky.p5_bind')::uuid;
 rid uuid := current_setting('lucky.p5_room')::uuid;
 cutoff bigint := current_setting('lucky.p5_cutoff')::bigint;
 ids uuid[] := string_to_array(current_setting('lucky.p5_roster'),',')::uuid[];
 now_ms bigint := floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM pg_advisory_xact_lock(451750,1290);
 -- Lock room inventory so the context can't change between scope check and DDL.
 LOCK TABLE game.rooms IN SHARE ROW EXCLUSIVE MODE;
 IF b=rid OR cutoff<=now_ms OR cutoff>now_ms+900000 OR cardinality(ids)<>4
 OR (SELECT count(DISTINCT x) FROM unnest(ids) x)<>4
 OR NOT EXISTS(SELECT FROM game.staging_acceptance_binding o JOIN game.rooms r USING(room_id)
   WHERE o.project_ref='tpwmcozkzlvolehozzri' AND r.status='closed')
 OR EXISTS(SELECT FROM game.rooms WHERE status='playing' OR room_id=rid)
 OR EXISTS(SELECT FROM game.leaderboard_archives)
 OR (SELECT count(*) FROM game.players WHERE uid=ANY(ids))<>4
 OR NOT EXISTS(SELECT FROM game.rooms r WHERE r.mode='free' AND r.status='finished'
   AND jsonb_array_length(r.seats)=4 AND
   (SELECT array_agg(s->>'uid' ORDER BY s->>'uid') FROM jsonb_array_elements(r.seats) s)
    =(SELECT array_agg(x::text ORDER BY x::text) FROM unnest(ids) x))
 OR to_regnamespace('qa_p5_scope') IS NOT NULL OR to_regnamespace('qa_durable_match') IS NOT NULL
 OR to_regnamespace('qa_roll_relay') IS NOT NULL OR to_regrole('lucky_p5_qa_write_lab') IS NOT NULL
 THEN RAISE EXCEPTION 'P5 prepare guard refused this database or scope'; END IF;
END $guard$;
CREATE SCHEMA qa_p5_scope;
REVOKE ALL ON SCHEMA qa_p5_scope FROM PUBLIC;
CREATE TABLE qa_p5_scope.binding(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 project_ref text NOT NULL CHECK(project_ref='tpwmcozkzlvolehozzri'),
 binding_id uuid NOT NULL, room_id uuid NOT NULL CHECK(room_id<>binding_id),
 roster_hash text NOT NULL CHECK(roster_hash ~ '^[a-f0-9]{64}$'),
 cutoff_ms bigint NOT NULL CHECK(cutoff_ms>0)
);
ALTER TABLE qa_p5_scope.binding ENABLE ROW LEVEL SECURITY;

CREATE SCHEMA qa_durable_match;
REVOKE ALL ON SCHEMA qa_durable_match FROM PUBLIC, anon, authenticated;
CREATE TABLE qa_durable_match.waiting (
 uid uuid PRIMARY KEY REFERENCES game.players(uid),
 mode text NOT NULL CHECK (mode IN ('free','vip')),
 generation uuid NOT NULL,
 position bigint GENERATED ALWAYS AS IDENTITY,
 expires_at timestamptz NOT NULL
);
CREATE INDEX waiting_fifo ON qa_durable_match.waiting(mode,position);
CREATE TABLE qa_durable_match.seats (
 uid uuid PRIMARY KEY REFERENCES game.players(uid),
 room_id uuid NOT NULL REFERENCES game.rooms(room_id),
 seat smallint NOT NULL CHECK(seat BETWEEN 0 AND 3),
 UNIQUE(room_id,seat)
);

ALTER TABLE qa_durable_match.waiting ENABLE ROW LEVEL SECURITY;
ALTER TABLE qa_durable_match.seats ENABLE ROW LEVEL SECURITY;

CREATE SCHEMA qa_roll_relay;
REVOKE ALL ON SCHEMA qa_roll_relay FROM PUBLIC, anon, authenticated;
CREATE TABLE qa_roll_relay.connections(
 room_id uuid NOT NULL REFERENCES game.rooms(room_id),
 uid uuid NOT NULL REFERENCES game.players(uid),
 generation uuid NOT NULL,
 PRIMARY KEY(room_id,uid)
);
CREATE TABLE qa_roll_relay.commands(
 room_id uuid NOT NULL REFERENCES game.rooms(room_id),
 uid uuid NOT NULL REFERENCES game.players(uid),
 generation uuid NOT NULL,
 owner_id uuid NOT NULL,
 lease_epoch bigint NOT NULL CHECK(lease_epoch>0),
 revision bigint NOT NULL CHECK(revision>=0),
 queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(room_id,lease_epoch,revision,generation)
);
CREATE INDEX qa_roll_expiry ON qa_roll_relay.commands(queued_at);
CREATE INDEX qa_roll_owner ON qa_roll_relay.commands(owner_id,room_id);
ALTER TABLE qa_roll_relay.connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE qa_roll_relay.commands ENABLE ROW LEVEL SECURITY;

ALTER TABLE qa_durable_match.seats ADD COLUMN generation uuid;
CREATE INDEX qa_durable_waiting_expiry ON qa_durable_match.waiting(expires_at);
ALTER TABLE qa_roll_relay.connections ADD COLUMN ready_generation uuid, ADD COLUMN ready_until timestamptz;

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

WITH input AS (
 SELECT array_agg(x::text ORDER BY x::text) AS roster
 FROM unnest(string_to_array(current_setting('lucky.p5_roster'),',')::uuid[]) x
)
INSERT INTO qa_p5_scope.binding(project_ref,binding_id,room_id,roster_hash,cutoff_ms,roster)
 SELECT 'tpwmcozkzlvolehozzri',current_setting('lucky.p5_bind')::uuid,current_setting('lucky.p5_room')::uuid,
    encode(sha256(convert_to(array_to_string(roster,','),'UTF8')),'hex'),
    current_setting('lucky.p5_cutoff')::bigint,roster FROM input;
