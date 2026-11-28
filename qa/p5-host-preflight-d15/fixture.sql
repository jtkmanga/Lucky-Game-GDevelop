-- Disposable native rehearsal only. No secret, host, account or service grants.
CREATE SCHEMA game;
CREATE SCHEMA auth;
REVOKE ALL ON SCHEMA game,auth FROM PUBLIC;
CREATE TABLE game.unrelated_ledger (n int);
INSERT INTO game.unrelated_ledger VALUES(70);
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
CREATE ROLE lucky_p5_qa_probe_login NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
 NOREPLICATION NOINHERIT NOBYPASSRLS;
ALTER ROLE lucky_p5_qa_probe_login SET default_transaction_read_only=on;
GRANT USAGE ON SCHEMA qa_p5_scope TO lucky_p5_qa_probe_login;
GRANT SELECT(project_ref,binding_id,room_id,roster_hash,cutoff_ms) ON qa_p5_scope.binding TO lucky_p5_qa_probe_login;
CREATE POLICY probe_read ON qa_p5_scope.binding FOR SELECT TO lucky_p5_qa_probe_login USING(true);
