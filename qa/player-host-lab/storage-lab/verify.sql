\set ON_ERROR_STOP on
DO $$
DECLARE d bytea:=decode(repeat('ab',32),'hex');
BEGIN
 IF study.settle(0::smallint,1,d,8,10,'{}')<>'expired' OR study.settle(0::smallint,2,d,8,10,'{}')<>'expired'
 THEN RAISE EXCEPTION 'pruned retry'; END IF;
 IF study.settle(0::smallint,3,d,8,10,'{}')<>'applied' THEN RAISE EXCEPTION 'new score'; END IF;
 IF (SELECT points FROM study.score WHERE uid=8)<>30 THEN RAISE EXCEPTION 'wrong balance'; END IF;
END $$;
SELECT jsonb_build_object('check','seal-restart-and-retry','passed',true,'oldRetriesApplied',0,'remainingBalance',30);
