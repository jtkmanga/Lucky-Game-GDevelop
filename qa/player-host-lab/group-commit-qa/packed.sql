CREATE SCHEMA batch_qa;
CREATE TABLE batch_qa.room(room integer PRIMARY KEY, epoch integer NOT NULL DEFAULT 1, rev integer NOT NULL DEFAULT 0, cp integer NOT NULL DEFAULT 0, closed boolean NOT NULL DEFAULT false, snapshot bytea);
CREATE TABLE batch_qa.tail(room integer REFERENCES batch_qa.room, rev integer, move bytea NOT NULL, PRIMARY KEY(room,rev));
CREATE TABLE batch_qa.award(room integer REFERENCES batch_qa.room, seat integer, points integer CHECK(points>0), PRIMARY KEY(room,seat));
-- Request keys are fixture IDs. No public roles or client credentials in this lab.
CREATE PROCEDURE batch_qa.commit_turns(p bytea) LANGUAGE plpgsql AS $$
DECLARE
 i int := 1; k int; e int; r int; n int; flag int; j int; points int;
 move bytea; capture bytea; last_room int := 0; sz int := octet_length(p);
BEGIN
 IF sz<19 OR sz>524288 THEN RAISE EXCEPTION 'batch size'; END IF;
 FOR entry IN 1..128 LOOP
   IF i+18>sz THEN RAISE EXCEPTION 'truncated header'; END IF;
   k:=get_byte(p,i-1)*256+get_byte(p,i);
   e:=get_byte(p,i+1);
   r:=get_byte(p,i+2)*256+get_byte(p,i+3);
   flag:=get_byte(p,i+4);
   n:=get_byte(p,i+5)*256+get_byte(p,i+6);
   IF k<=last_room OR flag NOT IN (0,1) OR n>8192 OR (flag=1 AND n=0) THEN RAISE EXCEPTION 'entry'; END IF;
   last_room:=k;
   move:=substring(p from i+8 for 11);
   IF (flag=1 AND i+18+n+8>sz) OR i+18+n>sz THEN RAISE EXCEPTION 'truncated entry'; END IF;
   capture:=CASE WHEN n>0 THEN substring(p from i+19 for n) ELSE NULL END;
   i:=i+19+n;
   UPDATE batch_qa.room SET rev=r, cp=CASE WHEN capture IS NOT NULL THEN r ELSE batch_qa.room.cp END, snapshot=coalesce(capture,snapshot), closed=flag=1
    WHERE room=k AND epoch=e AND rev=r-1 AND NOT closed;
   IF NOT FOUND THEN RAISE EXCEPTION 'fenced room'; END IF;
   IF capture IS NULL THEN INSERT INTO batch_qa.tail VALUES(k,r,move);
   ELSE DELETE FROM batch_qa.tail WHERE room=k AND rev<=r;
   END IF;
   IF flag=1 THEN
     FOR j IN 1..4 LOOP
       points:=get_byte(p,i-1)*256+get_byte(p,i); i:=i+2;
       IF points>0 THEN INSERT INTO batch_qa.award VALUES(k,j,points); END IF;
     END LOOP;
   END IF;
   IF i=sz+1 THEN RETURN; END IF;
 END LOOP;
 RAISE EXCEPTION 'too many entries';
END $$;
