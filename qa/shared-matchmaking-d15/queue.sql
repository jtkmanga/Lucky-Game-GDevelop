-- Disposable PostgreSQL QA only. No dependencies on game or auth.
CREATE SCHEMA qa_shared_matchmaking;
REVOKE ALL ON SCHEMA qa_shared_matchmaking FROM PUBLIC;
CREATE SEQUENCE qa_shared_matchmaking.waiting_position;
CREATE TABLE qa_shared_matchmaking.waiting (
  uid uuid PRIMARY KEY,
  mode text NOT NULL CHECK (mode IN ('free','vip')),
  generation uuid NOT NULL,
  queued bigint NOT NULL UNIQUE DEFAULT nextval('qa_shared_matchmaking.waiting_position'::regclass),
  valid_until timestamptz NOT NULL
);
CREATE INDEX ON qa_shared_matchmaking.waiting (mode, queued);
CREATE TABLE qa_shared_matchmaking.batches (
  id uuid PRIMARY KEY,
  mode text NOT NULL CHECK (mode IN ('free','vip'))
);
CREATE TABLE qa_shared_matchmaking.assignments (
  uid uuid PRIMARY KEY,
  batch uuid NOT NULL REFERENCES qa_shared_matchmaking.batches(id),
  seat int NOT NULL CHECK (seat BETWEEN 0 AND 3),
  UNIQUE(batch,seat)
);

-- Global xact lock is reserved to this QA schema. Every writer takes it as
-- the first statement. No deployed code calls these functions.
CREATE FUNCTION qa_shared_matchmaking.register(p_uid uuid,p_mode text,p_gen uuid)
RETURNS text LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'queue prototype requires read committed';
  END IF;
  PERFORM pg_advisory_xact_lock(451750,1281);
  IF EXISTS (SELECT FROM qa_shared_matchmaking.assignments WHERE uid=p_uid) THEN
    RETURN 'assigned';
  END IF;
  -- New generation replaces old socket; a mode change joins the tail.
  INSERT INTO qa_shared_matchmaking.waiting(uid,mode,generation,valid_until)
  VALUES (p_uid,p_mode,p_gen,clock_timestamp()+interval '30 seconds')
  ON CONFLICT (uid) DO UPDATE SET
    mode=excluded.mode,generation=excluded.generation,valid_until=excluded.valid_until,
    queued=CASE WHEN waiting.mode=excluded.mode AND waiting.valid_until>clock_timestamp()
                THEN waiting.queued ELSE excluded.queued END;
  RETURN 'waiting';
END $$;

CREATE FUNCTION qa_shared_matchmaking.cancel(p_uid uuid,p_gen uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'queue prototype requires read committed';
  END IF;
  PERFORM pg_advisory_xact_lock(451750,1281);
  DELETE FROM qa_shared_matchmaking.waiting WHERE uid=p_uid AND generation=p_gen;
  RETURN FOUND;
END $$;

CREATE FUNCTION qa_shared_matchmaking.reserve(p_mode text,p_batch uuid)
RETURNS uuid LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog AS $$
DECLARE picked uuid[]; needed int; existing text;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'queue prototype requires read committed';
  END IF;
  PERFORM pg_advisory_xact_lock(451750,1281);
  needed := CASE p_mode WHEN 'free' THEN 4 WHEN 'vip' THEN 2 END;
  IF needed IS NULL THEN RAISE EXCEPTION 'unknown matchmaking mode'; END IF;
  SELECT mode INTO existing FROM qa_shared_matchmaking.batches WHERE id=p_batch;
  IF FOUND THEN
    IF existing <> p_mode THEN RAISE EXCEPTION 'reservation mode mismatch'; END IF;
    RETURN p_batch;
  END IF;
  SELECT array_agg(uid ORDER BY queued) INTO picked
    FROM (SELECT uid,queued FROM qa_shared_matchmaking.waiting
          WHERE mode=p_mode AND valid_until>clock_timestamp() ORDER BY queued LIMIT needed) q;
  IF coalesce(cardinality(picked),0)<>needed THEN RETURN NULL; END IF;
  INSERT INTO qa_shared_matchmaking.batches(id,mode) VALUES(p_batch,p_mode);
  INSERT INTO qa_shared_matchmaking.assignments(uid,batch,seat)
   SELECT s.uid,p_batch,(s.seq-1)::int FROM unnest(picked) WITH ORDINALITY s(uid,seq);
  DELETE FROM qa_shared_matchmaking.waiting WHERE uid=ANY(picked);
  RETURN p_batch;
END $$;

REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA qa_shared_matchmaking FROM PUBLIC;
