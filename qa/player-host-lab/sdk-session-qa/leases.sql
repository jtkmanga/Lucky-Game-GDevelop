CREATE SCHEMA session_qa;
CREATE TABLE session_qa.lease(hash text PRIMARY KEY, uid uuid NOT NULL,sid uuid NOT NULL,expires_ms bigint NOT NULL);
CREATE INDEX ON session_qa.lease(uid,sid);
CREATE TABLE session_qa.revoked_sid(uid uuid NOT NULL,sid uuid NOT NULL,until_ms bigint NOT NULL,PRIMARY KEY(uid,sid));
CREATE TABLE session_qa.feed_head(id integer PRIMARY KEY CHECK(id=1), seq bigint NOT NULL);
INSERT INTO session_qa.feed_head VALUES(1,0);
CREATE TABLE session_qa.revocations(seq bigint PRIMARY KEY,uid uuid NOT NULL,sid uuid NOT NULL,until_ms bigint NOT NULL);
-- One transaction advances the cursor, writes revocation and blocks replacement
-- authorization for matching provider session; the lab does not prune this stream.
CREATE PROCEDURE session_qa.revoke(u uuid,s uuid,tombstone_ttl bigint) LANGUAGE plpgsql AS $$
DECLARE serial bigint;
BEGIN
 UPDATE session_qa.feed_head SET seq=seq+1 WHERE id=1 RETURNING seq INTO serial;
 INSERT INTO session_qa.revoked_sid VALUES(u,s,tombstone_ttl) ON CONFLICT DO NOTHING;
 INSERT INTO session_qa.revocations VALUES(serial,u,s,tombstone_ttl);
END $$;
