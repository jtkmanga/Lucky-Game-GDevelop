\set ON_ERROR_STOP on
DO $$
DECLARE d bytea:=decode(repeat('ab',32),'hex');
BEGIN
 IF study.settle(0::smallint,2,d,8,10,'{}')<>'duplicate' THEN RAISE EXCEPTION 'restart retry'; END IF;
 IF study.seal(0::smallint,2)<>'sealed' THEN RAISE EXCEPTION 'seal'; END IF;
 IF study.seal(0::smallint,1)<>'bad-fence' THEN RAISE EXCEPTION 'rewind'; END IF;
END $$;
