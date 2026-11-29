-- Disposable PostgreSQL fixture only. No references to application schemas.
BEGIN;
DO $guard$
BEGIN
  IF current_database() <> 'lucky_multiwriter_qa'
     OR session_user <> 'lucky_multiwriter_operator'
     OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
  THEN RAISE EXCEPTION 'P5_LOCAL_QA_ONLY'; END IF;
END
$guard$;
CREATE ROLE p5_lab_owner NOLOGIN NOINHERIT NOBYPASSRLS;
CREATE ROLE p5_lab_writer NOLOGIN NOINHERIT NOBYPASSRLS;
CREATE SCHEMA p5_lab AUTHORIZATION p5_lab_owner;
REVOKE ALL ON SCHEMA p5_lab FROM PUBLIC;
SET LOCAL ROLE p5_lab_owner;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE TABLE p5_lab.runs (
  run uuid PRIMARY KEY,
  cutoff timestamptz NOT NULL,
  retired boolean NOT NULL DEFAULT false
);
-- The operator fixes the expected roster before starting the two connections.
CREATE TABLE p5_lab.roster (
  run uuid REFERENCES p5_lab.runs ON DELETE CASCADE,
  uid uuid NOT NULL,
  ordinal smallint NOT NULL CHECK (ordinal BETWEEN 1 AND 20),
  PRIMARY KEY (run,uid),
  UNIQUE (run, ordinal)
);
-- Five distinct identifiers fixed by the operator; the writer cannot mint one.
CREATE TABLE p5_lab.slots (
  run uuid REFERENCES p5_lab.runs ON DELETE CASCADE,
  slot smallint NOT NULL CHECK (slot BETWEEN 1 AND 5),
  room uuid NOT NULL UNIQUE,
  PRIMARY KEY (run,slot),
  UNIQUE (run,slot,room)
);
CREATE TABLE p5_lab.rooms (
  run uuid NOT NULL,
  slot smallint NOT NULL,
  room uuid NOT NULL,
  revision smallint NOT NULL DEFAULT 0 CHECK (revision BETWEEN 0 AND 4),
  PRIMARY KEY (run,room),
  UNIQUE (run,slot),
  FOREIGN KEY (run,slot,room) REFERENCES p5_lab.slots (run,slot,room) ON DELETE CASCADE
);
CREATE TABLE p5_lab.seats (
  run uuid NOT NULL,
  room uuid NOT NULL,
  uid uuid NOT NULL,
  seat smallint NOT NULL CHECK (seat BETWEEN 0 AND 3),
  PRIMARY KEY (run,uid),
  UNIQUE (run,room,seat),
  UNIQUE (run,room,uid),
  FOREIGN KEY (run,room) REFERENCES p5_lab.rooms ON DELETE CASCADE,
  FOREIGN KEY (run,uid) REFERENCES p5_lab.roster ON DELETE CASCADE
);
CREATE TABLE p5_lab.receipts (
  run uuid NOT NULL,
  room uuid NOT NULL,
  revision smallint NOT NULL CHECK (revision BETWEEN 1 AND 4),
  uid uuid NOT NULL,
  roll smallint NOT NULL CHECK (roll BETWEEN 1 AND 6),
  PRIMARY KEY (run,room,revision),
  FOREIGN KEY (run,room) REFERENCES p5_lab.rooms ON DELETE CASCADE,
  FOREIGN KEY (run,room,uid) REFERENCES p5_lab.seats (run,room,uid) ON DELETE CASCADE
);

-- Used inside owner functions, not callable by the writer. In a hosted
-- implementation, bind each login to its exact run via immutable catalog data.
-- The local rehearsal uses one explicit run per role and an out-of-scope sentinel.
CREATE TABLE p5_lab.bindings (
  login name PRIMARY KEY,
  run uuid NOT NULL UNIQUE REFERENCES p5_lab.runs ON DELETE CASCADE
);
CREATE FUNCTION p5_lab.check_live(p_run uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $body$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM p5_lab.bindings b JOIN p5_lab.runs r USING (run)
    WHERE b.login = session_user AND b.run = p_run AND NOT r.retired
      AND r.cutoff > pg_catalog.clock_timestamp()
  ) THEN RAISE EXCEPTION USING ERRCODE='P5101', MESSAGE='P5_SCOPE_INACTIVE'; END IF;
END
$body$;

CREATE FUNCTION p5_lab.allocate(p_run uuid, p_members uuid[])
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
DECLARE next_room uuid; next_slot smallint;
BEGIN
  PERFORM p5_lab.check_live(p_run);
  -- Both writer sessions share this transaction lock. Keep it allocation-only:
  -- appends in different admitted rooms do not contend on the run row.
  PERFORM 1 FROM p5_lab.runs r WHERE r.run = p_run FOR UPDATE;
  PERFORM p5_lab.check_live(p_run);
  IF pg_catalog.array_ndims(p_members) IS DISTINCT FROM 1
     OR pg_catalog.cardinality(p_members) IS DISTINCT FROM 4
     OR (SELECT count(DISTINCT u) FROM pg_catalog.unnest(p_members) AS x(u)) <> 4
     OR (SELECT count(*) FROM p5_lab.roster r WHERE r.run=p_run AND r.uid=ANY(p_members)) <> 4
  THEN RAISE EXCEPTION USING ERRCODE='P5102', MESSAGE='P5_ROSTER_MISMATCH'; END IF;
  IF EXISTS (SELECT 1 FROM p5_lab.seats s WHERE s.run=p_run AND s.uid=ANY(p_members))
  THEN RAISE EXCEPTION USING ERRCODE='P5103', MESSAGE='P5_ALREADY_SEATED'; END IF;
  SELECT s.slot,s.room INTO next_slot,next_room FROM p5_lab.slots s
    WHERE s.run=p_run AND NOT EXISTS (
      SELECT 1 FROM p5_lab.rooms r WHERE r.run=s.run AND r.slot=s.slot
    ) ORDER BY s.slot LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='P5104', MESSAGE='P5_ROOM_LIMIT';
  END IF;
  INSERT INTO p5_lab.rooms(run,slot,room) VALUES (p_run,next_slot,next_room);
  INSERT INTO p5_lab.seats(run,room,uid,seat)
    SELECT p_run,next_room,u,(ordinality-1)::smallint
    FROM pg_catalog.unnest(p_members) WITH ORDINALITY AS x(u,ordinality);
  RETURN next_room;
END
$body$;

CREATE FUNCTION p5_lab.append_roll(p_run uuid, p_room uuid, p_previous integer, p_uid uuid, p_roll integer)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
DECLARE rev integer;
BEGIN
  PERFORM p5_lab.check_live(p_run);
  SELECT r.revision INTO rev FROM p5_lab.rooms r
    WHERE r.run=p_run AND r.room=p_room FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='P5105', MESSAGE='P5_ROOM_OUT_OF_SCOPE';
  END IF;
  PERFORM p5_lab.check_live(p_run);
  IF p_previous IS DISTINCT FROM rev OR rev>=4 OR p_roll IS NULL OR p_roll NOT BETWEEN 1 AND 6
     OR NOT EXISTS (
       SELECT 1 FROM p5_lab.seats s WHERE s.run=p_run AND s.room=p_room AND s.seat=rev AND s.uid=p_uid
     )
  THEN RAISE EXCEPTION USING ERRCODE='P5106', MESSAGE='P5_ROLL_OUT_OF_SCOPE'; END IF;
  INSERT INTO p5_lab.receipts(run,room,revision,uid,roll) VALUES(p_run,p_room,rev+1,p_uid,p_roll);
  UPDATE p5_lab.rooms SET revision=rev+1 WHERE run=p_run AND room=p_room;
  RETURN rev+1;
END
$body$;

REVOKE ALL ON ALL TABLES IN SCHEMA p5_lab FROM PUBLIC, p5_lab_writer;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA p5_lab FROM PUBLIC, p5_lab_writer;
GRANT USAGE ON SCHEMA p5_lab TO p5_lab_writer;
GRANT EXECUTE ON FUNCTION p5_lab.allocate(uuid,uuid[]),
  p5_lab.append_roll(uuid,uuid,integer,uuid,integer) TO p5_lab_writer;
COMMIT;
