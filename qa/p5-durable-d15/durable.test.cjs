'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {fork}=require('node:child_process');
const {once}=require('node:events');
const {join}=require('node:path');
const {Pool}=require('pg');
const {resumeViaOwner}=require('./resume.cjs');
const db=new URL(process.env.LUCKY_QA_DATABASE_URL);
assert.equal(db.hostname,'127.0.0.1');assert.equal(db.pathname,'/lucky_queue_qa');
const pool=new Pool({connectionString:db.toString()});
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
function worker(owner){
 const p=fork(join(__dirname,'worker.cjs'),[],{env:{...process.env,LUCKY_QA_OWNER:id(owner)}});
 let seq=0;const pending=new Map();
 p.on('message',m=>{const done=pending.get(m.seq);if(done){pending.delete(m.seq);m.error?done.reject(Error(m.error)):done.resolve(m.value);}});
 p.on('exit',()=>{for(const x of pending.values())x.reject(Error('worker stopped'));pending.clear();});
 return {p,ask(op,...args){return new Promise((resolve,reject)=>{const n=++seq;pending.set(n,{resolve,reject});p.send({seq:n,op,args},err=>{if(err){pending.delete(n);reject(err);}});});}};
}
let a,b;
const reg=(w,n,m='free',g=n)=>w.ask('register',id(n),m,id(g));
before(async()=>{
 const r=await pool.query('SHOW server_version_num');
 assert.equal(Math.floor(Number(r.rows[0].server_version_num)/10000),17);
 const uids=Array.from({length:117},(_,i)=>id(i+1));
 await pool.query('INSERT INTO auth.users SELECT unnest($1::uuid[])',[uids]);
 await pool.query("INSERT INTO game.players(uid,display_name,name_key) SELECT uid,'Player '||n,'player '||n FROM unnest($1::uuid[]) WITH ORDINALITY x(uid,n)",[uids]);
 a=worker(301);b=worker(302);
 assert.notEqual(a.p.pid,b.p.pid);
 for(const w of [a,b])assert.deepEqual(await w.ask('identity'),{
  role:'lucky_game_server_login',login:'lucky_game_server_login',vip_write:false,browser_queue:false,
 });
});
after(async()=>{
 await Promise.all([a,b].filter(Boolean).map(async w=>{if(w.p.exitCode===null){const exited=once(w.p,'exit');w.p.send({op:'stop'});await exited;}}));
 await pool.end();
});
test('Free4 split across two Node workers creates exactly one real stored game and four ordered seats', {timeout:8000}, async()=>{
 await reg(a,1);await reg(b,2);
 assert.equal(await a.ask('allocate','free',id(101)),null);
 await reg(a,3);await reg(b,4);
 const both=await Promise.all([a.ask('allocate','free',id(101)),b.ask('allocate','free',id(102))]);
 assert.equal(both.filter(Boolean).length,1);
 const w=both[0]?a:b,other=both[0]?b:a, owner=both[0]?301:302;
 const roomId=both.find(Boolean).roomId;
 assert.equal((await w.ask('allocate','free',roomId)).replay,true);
 assert.deepEqual(await reg(other,1),{state:'assigned',roomId});
 const dbrow=(await pool.query('SELECT * FROM game.rooms WHERE room_id=$1',[roomId])).rows[0];
 assert.deepEqual(dbrow.seats.map(x=>x.uid),[1,2,3,4].map(id));
 assert.equal(dbrow.game_state.players.length,4);assert.equal(dbrow.lease_owner,id(owner));
 assert.equal(dbrow.lease_epoch,'1');assert.equal(dbrow.revision,'0');
 const route=await other.ask('route',id(2));
 assert.deepEqual(route,{room_id:roomId,lease_owner:id(owner),lease_epoch:'1',seat:1});
 // Test IPC is the relay stand-in: the nonowner cannot return its own data.
 assert.equal(await other.ask('ownerSnapshot',id(2),roomId,'1'),null);
 assert.equal(await w.ask('ownerSnapshot',id(17),roomId,'1'),null);
 const snap=await w.ask('ownerSnapshot',id(2),roomId,'1');
 assert.equal(snap.revision,'0');assert.equal(snap.seat,1);
 assert.equal(snap.game_state.players.length,4);
 assert.deepEqual(await w.ask('route',id(2)),route);

 const peer=(o,{uid,roomId,epoch})=>(o===id(owner)?w:other).ask('ownerSnapshot',uid,roomId,epoch);
 const makeResume=(adapter=peer,timeoutMs=750)=>resumeViaOwner({route:uid=>other.ask('route',uid),callOwner:adapter,timeoutMs});
 assert.equal((await makeResume()(id(2))).status,'resumed');
 assert.equal((await makeResume(()=>new Promise(()=>{}),25)(id(2))).status,'retry');
 assert.equal((await makeResume()(id(17))).status,'not_ready');

 // Expire/take over while a valid old response is in flight. An actual lease
 // adapter increments the epoch and the old response must not reach the seat.
 const stale=await makeResume(async(o,req)=>{
  const buffered=await peer(o,req);
  await pool.query("UPDATE game.rooms SET lease_until=clock_timestamp()-interval '1 second' WHERE room_id=$1",[roomId]);
  assert.equal(await w.ask('ownerSnapshot',id(2),roomId,'1'),null);
  assert.equal((await other.ask('claim',roomId)).leaseEpoch,2);
  return buffered;
 })(id(2));
 assert.deepEqual(stale,{status:'retry'});
 assert.equal(await other.ask('ownerSnapshot',id(2),roomId,'1'),null);
 assert.equal(await w.ask('ownerSnapshot',id(2),roomId,'2'),null);
 const fresh=await w.ask('route',id(2));
 assert.equal(fresh.lease_epoch,'2');assert.notEqual(fresh.lease_owner,route.lease_owner);
 assert.equal((await other.ask('ownerSnapshot',id(2),roomId,'2')).seat,1);
 const resumed=await makeResume()(id(2));
 assert.equal(resumed.epoch,'2');assert.equal(resumed.snapshot.room_id,roomId);assert.equal(resumed.snapshot.seat,1);
});
test('a real SQL failure after room insert rolls back room, seat index and queue consumption', {timeout:8000}, async()=>{
 for(const n of [5,6,7,8])await reg(n%2?a:b,n);
 await pool.query(`CREATE FUNCTION qa_durable_match.fail_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN RAISE EXCEPTION 'fixture assignment failure'; END $$;
 CREATE TRIGGER fail_assignment BEFORE INSERT ON qa_durable_match.seats FOR EACH ROW EXECUTE FUNCTION qa_durable_match.fail_assignment()`);
 try{await assert.rejects(a.ask('allocate','free',id(103)),/P0001/);}finally{
  await pool.query('DROP TRIGGER fail_assignment ON qa_durable_match.seats; DROP FUNCTION qa_durable_match.fail_assignment()');
 }
 assert.equal((await pool.query('SELECT 1 FROM game.rooms WHERE room_id=$1',[id(103)])).rowCount,0);
 assert.equal((await pool.query('SELECT 1 FROM qa_durable_match.seats WHERE room_id=$1',[id(103)])).rowCount,0);
 assert.equal((await pool.query("SELECT 1 FROM qa_durable_match.waiting WHERE mode='free'")).rowCount,4);
 assert.equal((await b.ask('allocate','free',id(104))).roomId,id(104));
});
test('VIP allocation revalidates expired/revoked entitlements and never consumes valid Free seats', {timeout:8000},async()=>{
 await reg(a,9,'vip',91);await reg(b,9,'vip',92);
 assert.equal(await a.ask('cancel',id(9),id(91)),false);
 await reg(a,10,'vip');await reg(b,11,'vip');await reg(b,12);
 await pool.query(`INSERT INTO game.vip_entitlements(uid,status,expires_at,grant_ref)
 SELECT uid,s,clock_timestamp()+(n::int*interval '1 second'),'synthetic-'||i FROM
 unnest($1::uuid[],ARRAY['active','revoked','active'],ARRAY[600,600,-600]) WITH ORDINALITY x(uid,s,n,i)`,[[9,10,11].map(id)]);
 assert.equal(await a.ask('allocate','vip',id(105)),null);
 assert.equal(await b.ask('allocate','vip',id(106)),null);
 await pool.query("UPDATE game.vip_entitlements SET expires_at=clock_timestamp()+interval '10 minutes' WHERE uid=$1",[id(11)]);
 await reg(b,11,'vip');
 assert.equal((await a.ask('allocate','vip',id(107))).roomId,id(107));
 const r=(await pool.query('SELECT mode,seats,game_state FROM game.rooms WHERE room_id=$1',[id(107)])).rows[0];
 assert.equal(r.mode,'vip');assert.deepEqual(r.seats.map(s=>s.uid),[9,11].map(id));assert.equal(r.game_state.players.length,2);
 assert.equal((await pool.query('SELECT mode FROM qa_durable_match.waiting WHERE uid=$1',[id(12)])).rows[0].mode,'free');
});

test('lost commit reply reconciles the existing seat from the other worker', {timeout:8000},async()=>{
 assert.equal(await b.ask('cancel',id(12),id(12)),true);
 const users=[13,14,15,16];
 for(const u of users)await reg(u%2?a:b,u);
 await assert.rejects(a.ask('lostAckAllocate','free',id(114)),/MATCH_OUTCOME_UNKNOWN/);
 assert.deepEqual(await reg(b,14),{state:'assigned',roomId:id(114)});
 const route=await b.ask('route',id(14));
 assert.equal(route.room_id,id(114));assert.equal(route.seat,1);
 assert.equal(await a.ask('allocate','free',id(115)),null);
 assert.equal((await pool.query('SELECT 1 FROM game.rooms WHERE room_id=$1',[id(115)])).rowCount,0);
});
test('100 synthetic Free arrivals converge to 25 stored rooms without duplicates', {timeout:12000},async t=>{
 const started=performance.now();
 const ids=Array.from({length:100},(_,i)=>i+18);
 const intake=await Promise.all(ids.map(n=>(n%2?a:b).ask('register',id(n),'free',id(n))));
 assert.ok(intake.every(x=>x.state==='waiting'));
 const candidates=Array.from({length:26},(_,i)=>i+500);
 const matches=await Promise.all(candidates.map(n=>(n%2?a:b).ask('allocate','free',id(n))));
 assert.equal(matches.filter(Boolean).length,25);
 const result=await pool.query(`SELECT count(DISTINCT s.room_id)::int AS rooms,count(*)::int AS seats,
 count(*) FILTER (WHERE r.mode='free' AND jsonb_array_length(r.seats)=4)::int AS consistent
 FROM qa_durable_match.seats s JOIN game.rooms r USING(room_id) WHERE s.uid=ANY($1::uuid[])`,[ids.map(id)]);
 assert.deepEqual(result.rows[0],{rooms:25,seats:100,consistent:100});
 assert.equal((await pool.query("SELECT 1 FROM qa_durable_match.waiting WHERE mode='free'")).rowCount,0);
 t.diagnostic('local synthetic allocation batch: '+Math.round(performance.now()-started)+'ms; not a CCU measurement');
});
