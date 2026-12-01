-- Disposable local experiment only. Do not deploy directly.
CREATE SCHEMA study;
REVOKE ALL ON SCHEMA study FROM PUBLIC;

CREATE TABLE study.checkpoint(shard smallint PRIMARY KEY,floor bigint NOT NULL,issued bigint NOT NULL CHECK(floor<=issued));
INSERT INTO study.checkpoint VALUES(0,0,30000);
CREATE TABLE study.ticket(
 shard smallint NOT NULL REFERENCES study.checkpoint,
 seq bigint NOT NULL,
 digest bytea NOT NULL CHECK(octet_length(digest)=32),
 PRIMARY KEY(shard,seq)
);
CREATE TABLE study.detail(
 shard smallint NOT NULL,seq bigint NOT NULL,receipt jsonb NOT NULL,
 PRIMARY KEY(shard,seq),FOREIGN KEY(shard,seq) REFERENCES study.ticket ON DELETE CASCADE
);
CREATE TABLE study.score(uid bigint PRIMARY KEY, points bigint NOT NULL);
-- Size comparison mirrors V2 shapes separately, no triggers/default settings added.
CREATE TABLE study.old_result(match_id text PRIMARY KEY,record jsonb NOT NULL,digest bytea NOT NULL);
CREATE TABLE study.old_award(match_id text REFERENCES study.old_result,uid text NOT NULL,points integer NOT NULL,PRIMARY KEY(match_id,uid));
CREATE TABLE study.size_ticket(LIKE study.ticket INCLUDING INDEXES);
CREATE TABLE study.size_detail(LIKE study.detail INCLUDING INDEXES);
CREATE TABLE study.size_award(shard smallint,seq bigint,uid bigint,points integer,PRIMARY KEY(shard,seq,uid));
