-- Disposable PostgreSQL 17 prototype catalog. Never run on Supabase or Production.
CREATE SCHEMA lab_rank;
REVOKE ALL ON SCHEMA lab_rank FROM PUBLIC;
CREATE TABLE lab_rank.result (
  match_id text PRIMARY KEY,
  record jsonb NOT NULL,
  digest bytea NOT NULL CHECK (octet_length(digest)=32)
);
CREATE TABLE lab_rank.award (
  match_id text REFERENCES lab_rank.result (match_id),
  uid text NOT NULL,
  points integer NOT NULL CHECK (points >= 0),
  PRIMARY KEY (match_id,uid)
);
REVOKE ALL ON ALL TABLES IN SCHEMA lab_rank FROM PUBLIC;
GRANT USAGE ON SCHEMA lab_rank TO lab_writer;
GRANT INSERT, SELECT ON ALL TABLES IN SCHEMA lab_rank TO lab_writer;
