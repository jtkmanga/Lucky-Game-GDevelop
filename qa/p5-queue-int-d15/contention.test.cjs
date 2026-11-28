'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {setTimeout:delay}=require('node:timers/promises');
const {Pool}=require('pg');
const {allocator}=require('../../backend/railway/shared-free-queue.cjs');
function loopback(key){
 const u=new URL(process.env[key]);
 assert.equal(u.hostname,'127.0.0.1');assert.equal(u.pathname,'/lucky_queue_qa');
 return u.toString();
}
function delayedPool(pool,ms,samples){
 return {connect:async()=>{
  const client=await pool.connect();
  return {release:bad=>client.release(bad),query:async(...args)=>{
   const v=await client.query(...args);
   samples.push(args[0].split(/\s+/)[0]);
   await delay(ms);return v;
  }};
 }};
}
const expected=process.env.LUCKY_QA_LOCK_EXPECT||'candidate';
assert.ok(['candidate','legacy'].includes(expected));
function pct(x,p){const s=[...x].sort((a,b)=>a-b);return Math.round(s[Math.ceil(p*s.length)-1]);}
test('native allocator contention and FIFO under synthetic client round-trip delay',{timeout:24000},async t=>{
 const admin=new Pool({connectionString:loopback('LUCKY_QA_DATABASE_URL')});
 const workers=[0,1].map(()=>new Pool({connectionString:loopback('LUCKY_QA_WORKER_URL'),max:5}));
 t.after(async()=>{await Promise.all([...workers,admin].map(x=>x.end()));});
 const ids=Array.from({length:12},()=>randomUUID()),gs=ids.map(()=>randomUUID());
 await admin.query('INSERT INTO auth.users SELECT unnest($1::uuid[])',[ids]);
 await admin.query(`INSERT INTO game.players(uid,display_name,name_key)
  SELECT id,'Lock QA '||i,'lock qa '||i FROM unnest($1::uuid[]) WITH ORDINALITY t(id,i)`,[ids]);
 const owner=randomUUID(),plain=allocator(workers[0],owner),other=allocator(workers[1],randomUUID());
 const q=[],durations=[],start=performance.now();
 const lanes=workers.map(w=>allocator(delayedPool(w,65,q),randomUUID()));
 await Promise.all(lanes.map(async(lane,k)=>{
  for(let i=k;i<ids.length;i+=2){
   const at=performance.now();
   assert.deepEqual(await lane.register(ids[i],'free',gs[i]),{state:'waiting'});
   durations.push(performance.now()-at);
  }
 }));
 const regMs=Math.round(performance.now()-start);
 const fifo=async()=>(await admin.query('SELECT uid,position::text,generation FROM qa_durable_match.waiting w ORDER BY w.position')).rows;
 const first=await fifo();assert.equal(first.length,12);
 const keep=first[0];const replaced=randomUUID();
 assert.deepEqual(await plain.register(keep.uid,'free',replaced),{state:'waiting'});
 assert.deepEqual((await fifo())[0],{...keep,generation:replaced});
 assert.equal(await other.cancel(keep.uid,keep.generation),false);
 const expired=first[2],fresh=randomUUID();
 await admin.query("UPDATE qa_durable_match.waiting SET expires_at=clock_timestamp()-interval '1s' WHERE uid=$1",[expired.uid]);
 await other.register(expired.uid,'free',fresh);
 const ordered=await fifo();
 assert.equal(ordered.at(-1).uid,expired.uid);
 assert.equal(ordered.at(-1).generation,fresh);
 const target=randomUUID();
 const holder=await admin.connect();
 let held=false,results;
 try{
  await holder.query('BEGIN');held=true;
  await holder.query('SELECT pg_advisory_xact_lock(451750,1282)');
  const tasks=[()=>plain.allocate('free',target),()=>other.watch([{uid:keep.uid,generation:replaced}]),()=>other.prune()];
  const ready=Promise.all(tasks.map(async f=>{
   const at=performance.now();
   try{return {value:await f(),ms:Math.round(performance.now()-at)};}
   catch(e){return {code:e.code,ms:Math.round(performance.now()-at)};}
  }));
  await delay(2250);
  results=await ready;
  assert.equal((await admin.query('SELECT count(*)::int n FROM game.rooms')).rows[0].n,0);
  assert.deepEqual(await fifo(),ordered);
  await holder.query('COMMIT');held=false;
 } finally{if(held)await holder.query('ROLLBACK').catch(()=>{});holder.release();}
 if(expected==='candidate'){
  assert.deepEqual(results.map(x=>x.value),[{deferred:true},null,undefined]);
  assert.ok(results.every(x=>x.ms<500&&x.code===undefined));
 }else assert.ok(results.every(x=>x.code==='55P03'&&x.ms>=1900));
 assert.deepEqual(await plain.allocate('free',target),{roomId:target,replay:false});
 assert.deepEqual(await plain.allocate('free',target),{roomId:target,replay:true});
 const state=(await admin.query('SELECT seats,deadline_ms FROM game.rooms WHERE room_id=$1',[target])).rows[0];
 assert.deepEqual(state.seats.map(x=>x.uid),ordered.slice(0,4).map(x=>x.uid));
 assert.equal(state.deadline_ms,null);
 assert.equal((await fifo()).length,8);
 assert.equal((await other.watch([{uid:keep.uid,generation:replaced}]))[0].room_id,target);
 assert.deepEqual(await other.register(keep.uid,'free',randomUUID()),{state:'assigned',roomId:target});
 t.diagnostic('LOCK_RESULT '+JSON.stringify({mode:expected,registrations:12,injectedMsPerQuery:65,queryCount:q.length,regWallMs:regMs,regP50:pct(durations,.5),regP95:pct(durations,.95),heldLockMs:2250,optionalMs:results.map(x=>x.ms),optionalErrors:results.filter(x=>x.code).length}));
});
