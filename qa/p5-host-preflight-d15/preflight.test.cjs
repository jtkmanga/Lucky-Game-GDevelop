'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {Client}=require('pg');
const {execFileSync,spawnSync}=require('node:child_process');
const gate=require('../../backend/railway/staging-free4-preflight.cjs');
const u=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const roster=[1,2,3,4].map(u),now=Date.now();
const ca=resolve(__dirname,'../../prod-ca-2021.crt');
const env={
 LUCKY_P5_PREFLIGHT:'true',RAILWAY_PROJECT_ID:gate.PROJECT,RAILWAY_ENVIRONMENT_ID:gate.ENV,
 RAILWAY_SERVICE_ID:gate.SERVICE,RAILWAY_ENVIRONMENT_NAME:'staging',
 SUPABASE_URL:`https://${gate.REF}.supabase.co`,SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic_preflight_only',
 LUCKY_P5_CUTOFF_MS:String(now+300000),LUCKY_P5_QA_UIDS:roster.join(','),LUCKY_P5_ROOM_ID:u(11),LUCKY_P5_BINDING_ID:u(12),
 LUCKY_P5_PROBE_DATABASE_URL:`postgresql://${gate.ROLE}.${gate.REF}:fakeonly@${gate.POOL_HOST}:5432/postgres`,
 PG_SSL_ROOT_CERT_PATH:ca
};
function local(key,user){
 const s=new URL(process.env[key]);
 assert.equal(s.hostname,'127.0.0.1');assert.equal(s.pathname,'/lucky_queue_qa');assert.equal(s.username,user);
 return new Client(s.toString());
}
const admin=local('LUCKY_QA_DATABASE_URL','lucky_queue_lab'),probe=local('LUCKY_QA_PROBE_URL',gate.ROLE);
before(async()=>{
 await admin.connect();await probe.connect();
 const sql='INSERT INTO qa_p5_scope.binding(project_ref,binding_id,room_id,roster_hash,cutoff_ms) VALUES($1,$2,$3,$4,$5)';
 await admin.query(sql,[gate.REF,env.LUCKY_P5_BINDING_ID,env.LUCKY_P5_ROOM_ID,gate.rosterDigest(roster),env.LUCKY_P5_CUTOFF_MS]);
});
after(async()=>{await probe.end();await admin.end();});
test('default-off and no external work when disabled',()=>{
 assert.equal(gate.parse({},now),null);
 assert.equal(gate.parse({LUCKY_P5_PREFLIGHT:'false'},now),null);
 const script=resolve(__dirname,'../../railway-runtime/backend/railway/run-staging-free4-preflight.cjs');
 const stdout=execFileSync(process.execPath,[script],{env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH}}).toString();
 assert.deepEqual(JSON.parse(stdout),{status:'disabled',writes:false});
});
test('packaged gameplay refuses P5 flag before configuration or listener startup',()=>{
 const server=resolve(__dirname,'../../railway-runtime/backend/railway/secure-server.cjs');
 for(const flag of ['true','malformed']){
  const r=spawnSync(process.execPath,[server],{env:{PATH:process.env.PATH,LUCKY_P5_PREFLIGHT:flag},encoding:'utf8',timeout:1500});
  assert.equal(r.status,1);assert.match(r.stderr,/P5_PREFLIGHT_REQUIRES_SEPARATE_OPERATOR_COMMAND/);
 }
});
test('exact four UID allowlist, Free only, strict expiry and verified TLS options',()=>{
 const profile=gate.parse(env,now);
 for(const id of roster){assert.equal(profile.allows(id,'free',now),true);assert.equal(profile.allows(id,'vip',now),false);}
 assert.equal(profile.allows(u(9),'free',now),false);
 assert.equal(profile.allows(roster[0],'free',profile.cutoffMs),false);
 assert.equal(gate.parse({...env,LUCKY_P5_QA_UIDS:[...roster].reverse().join(',')},now).hash,profile.hash);
 const cfg=gate.connectionOptions(profile,now);
 assert.equal(cfg.ssl.rejectUnauthorized,true);assert.equal(cfg.max,1);
 assert.throws(()=>gate.connectionOptions({...profile,caPath:'/nonexistent.crt'},now),{code:'P5_TLS_REQUIRED'});
});
test('Railway, auth, database and mixed-mode target controls refuse before a DB checkout',()=>{
 const cases=[
  ['RAILWAY_PROJECT_ID',u(4),'P5_WRONG_RAILWAY_TARGET'],['RAILWAY_ENVIRONMENT_ID',u(4),'P5_WRONG_RAILWAY_TARGET'],
  ['RAILWAY_SERVICE_ID',u(4),'P5_WRONG_RAILWAY_TARGET'],['RAILWAY_ENVIRONMENT_NAME','production','P5_WRONG_RAILWAY_TARGET'],
  ['SUPABASE_URL','https://llbkxnazkliskzcureec.supabase.co','P5_WRONG_AUTH_TARGET'],
  ['SUPABASE_PUBLISHABLE_KEY','service_role-fixture','P5_WRONG_AUTH_TARGET'],
  ['LUCKY_P5_PROBE_DATABASE_URL',env.LUCKY_P5_PROBE_DATABASE_URL+'?sslmode=disable','P5_WRONG_DATABASE_TARGET'],
  ['LUCKY_P5_PROBE_DATABASE_URL',env.LUCKY_P5_PROBE_DATABASE_URL.replace(gate.REF,'llbkxnazkliskzcureec'),'P5_WRONG_DATABASE_TARGET'],
  ['LUCKY_P5_PROBE_DATABASE_URL',env.LUCKY_P5_PROBE_DATABASE_URL.replace(gate.ROLE,'postgres'),'P5_WRONG_DATABASE_TARGET'],
  ['DATABASE_URL','nonempty','P5_PROFILE_CONFLICT'],['LUCKY_ARCHIVE_WRITER_QA','true','P5_PROFILE_CONFLICT'],
  ['LUCKY_P5_CUTOFF_MS',String(now-1),'P5_BAD_CUTOFF'],['LUCKY_P5_CUTOFF_MS',String(now+gate.MAX_MS+1),'P5_BAD_CUTOFF'],
  ['LUCKY_P5_QA_UIDS',[u(1),u(1),u(2),u(3)].join(','),'P5_INVALID_ROSTER'],
  ['LUCKY_P5_BINDING_ID',env.LUCKY_P5_ROOM_ID,'P5_BAD_BINDING']
 ];
 for(const [key,value,code] of cases)assert.throws(()=>gate.parse({...env,[key]:value},now),{code},key);
});
test('native restricted PostgreSQL login can read only its matching marker; wrong binding or expiry is rejected',async()=>{
 const profile=gate.parse(env,Date.now());
 assert.deepEqual(await gate.check(probe,profile),{status:'preflight-only',writes:false});
 await assert.rejects(gate.check(probe,{...profile,roomId:u(16)}),{code:'P5_DATABASE_BINDING_MISMATCH'});
 await assert.rejects(gate.check(probe,{...profile,hash:'f'.repeat(64)}),{code:'P5_DATABASE_BINDING_MISMATCH'});
 await assert.rejects(gate.check(probe,profile,profile.cutoffMs),{code:'P5_BAD_CUTOFF'});
 await assert.rejects(gate.check(probe,profile,Date.now()-10000),{code:'P5_DATABASE_CLOCK_OR_EXPIRY'});
 await assert.rejects(gate.check(admin,profile),{code:'P5_DATABASE_ROLE_DRIFT'});
 await assert.rejects(probe.query('SELECT n FROM game.unrelated_ledger'),{code:'42501'});
 await assert.rejects(probe.query('DELETE FROM qa_p5_scope.binding'));
});
test('native stage writer is fenced to one room, cannot grant rewards, and stops when the DB cutoff passes',async()=>{
 const profile=gate.parse(env,Date.now());
 await admin.query('UPDATE qa_p5_scope.binding SET roster=$1',[roster]);
 // The separate probe reads five columns only, even after the writer roster
 // has been added. Admin setup uses synthetic IDs solely in the local DB.
 assert.deepEqual(await gate.check(probe,profile),{status:'preflight-only',writes:false});
 await assert.rejects(probe.query('SELECT roster FROM qa_p5_scope.binding'),{code:'42501'});
 const allowed=profile.roomId,foreign=u(90);
 const seats=JSON.stringify(roster.map(uid=>({uid})));
 const state=JSON.stringify({mode:'free',over:false,current:0});
 const next=JSON.stringify({mode:'free',over:false,current:1});
 const insert=`INSERT INTO game.rooms(room_id,mode,seats,game_state,status,lease_owner,lease_epoch,lease_until)
  VALUES($1,'free',$2,$3,'playing',$4,1,clock_timestamp()+interval '30 seconds')`;
 await admin.query(insert,[foreign,seats,state,u(70)]);
 await admin.query('SET ROLE lucky_p5_qa_write_lab');
 try{
  assert.equal((await admin.query('SELECT 1 FROM game.rooms WHERE room_id=$1',[foreign])).rowCount,0);
  await assert.rejects(admin.query(insert,[u(91),seats,state,u(70)]),{code:'42501'});
  await assert.rejects(admin.query(insert,[allowed,JSON.stringify([{uid:u(7)}]),state,u(70)]),{code:'42501'});
  await admin.query(insert,[allowed,seats,state,u(70)]);
  await admin.query('BEGIN');
  try{
   assert.equal((await admin.query('UPDATE game.rooms SET game_state=$2,revision=1 WHERE room_id=$1',[allowed,next])).rowCount,1);
   await admin.query(`INSERT INTO game.turn_receipts(room_id,revision,previous_revision,lease_epoch,event_type,actor_index,roll,outcome,game_state,award_events)
    VALUES($1,1,0,1,'roll',0,4,'{}',$2,'[]')`,[allowed,next]);
   await admin.query('COMMIT');
  }catch(e){await admin.query('ROLLBACK');throw e;}
  await assert.rejects(admin.query('SELECT * FROM game.score_events'),{code:'42501'});
  await assert.rejects(admin.query('DELETE FROM game.rooms WHERE room_id=$1',[allowed]),{code:'42501'});
  await assert.rejects(admin.query('SELECT * FROM game.players'),{code:'42501'});
 }finally{await admin.query('RESET ROLE');}
 await admin.query('UPDATE qa_p5_scope.binding SET cutoff_ms=$1',[Date.now()-1000]);
 await admin.query('SET ROLE lucky_p5_qa_write_lab');
 try{
  assert.equal((await admin.query('SELECT 1 FROM game.rooms WHERE room_id=$1',[allowed])).rowCount,0);
  assert.equal((await admin.query('UPDATE game.rooms SET revision=2 WHERE room_id=$1',[allowed])).rowCount,0);
 }finally{await admin.query('RESET ROLE');}
 assert.deepEqual((await admin.query('SELECT revision::int FROM game.rooms WHERE room_id=ANY($1::uuid[]) ORDER BY revision',[[allowed,foreign]])).rows,[{revision:0},{revision:1}]);
 assert.equal((await admin.query('SELECT count(*)::int AS n FROM game.score_events')).rows[0].n,0);
 await admin.query('UPDATE qa_p5_scope.binding SET cutoff_ms=$1',[env.LUCKY_P5_CUTOFF_MS]);
});
test('real role and ACL drift is rejected, then guarded rollback does not touch unrelated ledger',async()=>{
 const profile=gate.parse(env,Date.now());
 await admin.query('GRANT UPDATE(cutoff_ms) ON qa_p5_scope.binding TO lucky_p5_qa_probe_login');
 await assert.rejects(gate.check(probe,profile),{code:'P5_DATABASE_ROLE_DRIFT'});
 await admin.query('REVOKE UPDATE(cutoff_ms) ON qa_p5_scope.binding FROM lucky_p5_qa_probe_login');
 await admin.query('GRANT USAGE ON SCHEMA game TO lucky_p5_qa_probe_login');
 await assert.rejects(gate.check(probe,profile),{code:'P5_DATABASE_ROLE_DRIFT'});
 await admin.query('REVOKE USAGE ON SCHEMA game FROM lucky_p5_qa_probe_login');
 assert.deepEqual(await gate.check(probe,profile),{status:'preflight-only',writes:false});
 await admin.query('BEGIN');
 try{
  assert.equal((await admin.query('DELETE FROM game.turn_receipts WHERE room_id=$1',[profile.roomId])).rowCount,1);
  assert.equal((await admin.query('DELETE FROM game.rooms WHERE room_id=$1',[profile.roomId])).rowCount,1);
  await admin.query('COMMIT');
 }catch(e){await admin.query('ROLLBACK');throw e;}
 assert.deepEqual((await admin.query('SELECT room_id,revision::int FROM game.rooms')).rows,[{room_id:u(90),revision:0}]);
 await admin.query('ALTER ROLE lucky_p5_qa_probe_login NOLOGIN PASSWORD NULL');
 await probe.end();
 await admin.query(`DROP POLICY p5_room_read ON game.rooms; DROP POLICY p5_room_insert ON game.rooms; DROP POLICY p5_room_update ON game.rooms;
   DROP POLICY p5_receipt_read ON game.turn_receipts; DROP POLICY p5_receipt_insert ON game.turn_receipts;
   DROP FUNCTION qa_p5_scope.in_room(uuid),qa_p5_scope.exact_scope(uuid,text,jsonb,jsonb,text);
   DROP TABLE qa_p5_scope.binding; DROP SCHEMA qa_p5_scope;
   REVOKE SELECT,INSERT,UPDATE ON game.rooms FROM lucky_p5_qa_write_lab;
   REVOKE SELECT,INSERT ON game.turn_receipts FROM lucky_p5_qa_write_lab;
   REVOKE USAGE ON SCHEMA game FROM lucky_p5_qa_write_lab;
   DROP ROLE lucky_p5_qa_write_lab,lucky_p5_qa_probe_login`);
 const x=await admin.query("SELECT to_regnamespace('qa_p5_scope') AS scope,to_regrole('lucky_p5_qa_probe_login') AS role,(SELECT n FROM game.unrelated_ledger) AS ledger");
 assert.deepEqual(x.rows,[{scope:null,role:null,ledger:70}]);
});
