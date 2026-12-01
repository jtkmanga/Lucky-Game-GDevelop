\set ON_ERROR_STOP on
CREATE FUNCTION study.settle(s smallint,n bigint,d bytea,u bigint,pts integer,r jsonb)
RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,study AS $$
DECLARE slot study.checkpoint%ROWTYPE; saved bytea;
BEGIN
 SELECT * INTO STRICT slot FROM study.checkpoint WHERE shard=s FOR UPDATE;
 IF n<=slot.floor THEN RETURN 'expired'; END IF;
 IF n>slot.issued THEN RETURN 'unissued'; END IF;
 IF d IS NULL OR octet_length(d)<>32 OR pts IS NULL OR pts<0 THEN RAISE EXCEPTION 'bad input'; END IF;
 INSERT INTO study.ticket VALUES(s,n,d) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN
   SELECT digest INTO STRICT saved FROM study.ticket WHERE shard=s AND seq=n;
   IF saved<>d THEN RETURN 'conflict'; END IF;
   RETURN 'duplicate';
 END IF;
 INSERT INTO study.detail VALUES(s,n,r);
 INSERT INTO study.score AS sc VALUES(u,pts) ON CONFLICT(uid) DO UPDATE SET points=sc.points+excluded.points;
 RETURN 'applied';
END $$;
REVOKE ALL ON FUNCTION study.settle(smallint,bigint,bytea,bigint,integer,jsonb) FROM PUBLIC;
-- Fence is an explicit terminal decision. Advancing over a gap is rejected.
-- A skipped/abandoned ticket needs a separate durable terminal record before seal.
CREATE FUNCTION study.seal(s smallint, upto bigint) RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,study AS $$
DECLARE slot study.checkpoint%ROWTYPE;
BEGIN
 SELECT * INTO STRICT slot FROM study.checkpoint WHERE shard=s FOR UPDATE;
 IF upto<slot.floor OR upto>slot.issued THEN RETURN 'bad-fence'; END IF;
 IF (SELECT count(*) FROM study.ticket WHERE shard=s AND seq>slot.floor AND seq<=upto)<>upto-slot.floor
 THEN RETURN 'gap'; END IF;
 UPDATE study.checkpoint SET floor=upto WHERE shard=s;
 DELETE FROM study.ticket WHERE shard=s AND seq<=upto;
 RETURN 'sealed';
END $$;
REVOKE ALL ON FUNCTION study.seal(smallint,bigint) FROM PUBLIC;
DO $$
DECLARE d bytea:=decode(repeat('ab',32),'hex');
BEGIN
 IF study.settle(0::smallint,2,d,8,10,'{}')<>'applied' THEN RAISE EXCEPTION 'apply'; END IF;
 IF study.seal(0::smallint,2)<>'gap' THEN RAISE EXCEPTION 'gap'; END IF;
 IF study.settle(0::smallint,1,d,8,10,'{}')<>'applied' THEN RAISE EXCEPTION 'prior'; END IF;
 IF study.settle(0::smallint,30001,d,8,10,'{}')<>'unissued' THEN RAISE EXCEPTION 'unissued'; END IF;
 IF study.settle(0::smallint,1,decode(repeat('ac',32),'hex'),8,29,'{}')<>'conflict' THEN RAISE EXCEPTION 'conflict'; END IF;
END $$;
-- Distinct manager can discard recent history before the durable retry row expires.
DELETE FROM study.detail WHERE shard=0 AND seq=2;
