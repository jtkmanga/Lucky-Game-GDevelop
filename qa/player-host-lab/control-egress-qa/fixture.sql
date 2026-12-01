INSERT INTO auth.users SELECT ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid FROM generate_series(1,125) AS x(i);
INSERT INTO game.players(uid,display_name,name_key)
 SELECT id,'ผู้เล่นตัวอย่าง '||row_number() OVER(ORDER BY id),'qa-'||id::text FROM auth.users
 WHERE id<>'00000000-0000-4000-8000-000000000125';
INSERT INTO game.vip_entitlements(uid,status,expires_at,grant_ref)
 SELECT uid,CASE WHEN uid::text LIKE '%002' THEN 'revoked' ELSE 'active' END, clock_timestamp()+interval '30 days',uid::text FROM game.players WHERE uid::text LIKE '%001' OR uid::text LIKE '%002' OR uid::text LIKE '%003';
INSERT INTO game.rooms(room_id,mode,seats,game_state,deadline_ms,status)
SELECT ('10000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,
 CASE WHEN i%2=1 THEN 'free' ELSE 'vip' END,'[]'::jsonb,'{}'::jsonb,null,
 CASE WHEN i%3=0 THEN 'playing' WHEN i%3=1 THEN 'closed' ELSE 'finished' END
FROM generate_series(1,12) AS x(i);
INSERT INTO game.score_events(event_id,uid,mode,game_id,kind,points)
 SELECT 'free-'||uid,uid,'free','10000000-0000-4000-8000-000000000001'::uuid,'admin',42 FROM game.players
 UNION ALL SELECT 'vip-'||uid,uid,'vip','10000000-0000-4000-8000-000000000002'::uuid,'admin',13 FROM game.players;
CREATE SCHEMA meter_qa;
CREATE TABLE meter_qa.admin_grant(uid uuid PRIMARY KEY);
INSERT INTO meter_qa.admin_grant VALUES('00000000-0000-4000-8000-000000000001');
CREATE FUNCTION game.can_read_room_counts(a uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS 'SELECT EXISTS(SELECT FROM meter_qa.admin_grant WHERE uid=a)';
REVOKE ALL ON FUNCTION game.can_read_room_counts(uuid) FROM PUBLIC;
CREATE ROLE meter_admin_reader LOGIN NOSUPERUSER;
GRANT USAGE ON SCHEMA game,meter_qa TO meter_admin_reader;
GRANT EXECUTE ON FUNCTION game.can_read_room_counts(uuid) TO meter_admin_reader;
GRANT SELECT(uid) ON meter_qa.admin_grant TO meter_admin_reader;
GRANT SELECT(mode,status) ON game.rooms TO meter_admin_reader;
CREATE POLICY meter_read_counts ON game.rooms FOR SELECT TO meter_admin_reader USING(true);
INSERT INTO game.score_events(event_id,uid,mode,game_id,kind,points,created_at)
 SELECT 'history-'||i,'00000000-0000-4000-8000-000000000124','free','10000000-0000-4000-8000-000000000001','admin',i,now()-interval '5 days' FROM generate_series(1,20) AS x(i);
