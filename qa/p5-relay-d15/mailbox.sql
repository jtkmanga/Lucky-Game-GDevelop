-- Local disposable PostgreSQL only. Not a managed migration.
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
GRANT USAGE ON SCHEMA qa_roll_relay TO lucky_game_runtime;
GRANT SELECT,INSERT,UPDATE,DELETE ON qa_roll_relay.connections TO lucky_game_runtime;
GRANT SELECT,INSERT,DELETE ON qa_roll_relay.commands TO lucky_game_runtime;
CREATE POLICY relay_connections ON qa_roll_relay.connections TO lucky_game_runtime USING(true) WITH CHECK(true);
CREATE POLICY relay_commands ON qa_roll_relay.commands TO lucky_game_runtime USING(true) WITH CHECK(true);
