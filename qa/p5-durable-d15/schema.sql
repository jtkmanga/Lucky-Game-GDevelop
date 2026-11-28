-- Local QA only, requires disposable game schema 001-003.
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
CREATE INDEX qa_durable_active_roster ON game.rooms USING gin(seats jsonb_path_ops) WHERE status='playing';

ALTER TABLE qa_durable_match.waiting ENABLE ROW LEVEL SECURITY;
ALTER TABLE qa_durable_match.seats ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA qa_durable_match TO lucky_game_runtime;
GRANT USAGE ON SEQUENCE qa_durable_match.waiting_position_seq TO lucky_game_runtime;
GRANT SELECT,INSERT,UPDATE,DELETE ON qa_durable_match.waiting TO lucky_game_runtime;
GRANT SELECT,INSERT,DELETE ON qa_durable_match.seats TO lucky_game_runtime;
CREATE POLICY queue_runtime ON qa_durable_match.waiting TO lucky_game_runtime USING (true) WITH CHECK (true);
CREATE POLICY seat_runtime ON qa_durable_match.seats TO lucky_game_runtime USING (true) WITH CHECK (true);
