'use strict';
const assert=require('node:assert/strict'),{test}=require('node:test'),{Client,Pool}=require('pg');
const {randomUUID,randomBytes}=require('node:crypto'),{performance}=require('node:perf_hooks');
const {setTimeout:sleep}=require('node:timers/promises'),path=require('node:path'),fs=require('node:fs');
const root=path.resolve(process.env.LUCKY_REHEARSAL_RUNTIME), {render}=require('../catalog/render-catalog.cjs');
const {run,role}=require(path.join(root,'compiled-run.json'));
const {createRoomLeaseStore}=require(path.join(root,'backend/supabase/room-lease-store.cjs'));
const leaseBarrier=require(path.join(root,'backend/railway/lease-renewal-barrier.cjs'));
const source=fs.readFileSync(path.join(root,'backend/railway/secure-server.cjs'),'utf8');
const begin=source.indexOf('function renewRoomLease('),end=source.indexOf('function schedule(',begin);
assert.ok(begin>=0&&end>begin);
const make=new Function('store','rooms','OWNER_ID','RENEW_MS','LEASE_MS','leaseBarrier','haltRoom','sharedQueue','setTimeout','clearTimeout',
 source.slice(begin,end)+'\nreturn renewRoomLease;');
const url=new URL(process.env.LUCKY_CATALOG_OPERATOR_URL);
assert.equal(url.hostname,'127.0.0.1');assert.equal(url.pathname,'/lucky_catalog_qa');
assert.equal(url.username,'lucky_catalog_operator');
test('pinned renewal callback with scoped PG17 and real pg-pool checkout', {timeout:45000},async t=>{
 const op=new Client({connectionString:url.href});await op.connect();t.after(()=>op.end());
 const roster=Array.from({length:100},()=>randomUUID()),owner=randomUUID(),other=randomUUID();
 await op.query(render({run,ref:'tpwmcozkzlvolehozzri',db:'lucky_catalog_qa',uids:roster},'prepare').sql);
 const pass=randomBytes(20).toString('hex');
 await op.query("ALTER ROLE "+role+" LOGIN PASSWORD '"+pass+"'");
 const dsn=new URL(url.href);dsn.username=role;dsn.password=pass;
 const writer=new Client({connectionString:dsn.href});await writer.connect();t.after(()=>writer.end());
 const ids=[];
 for(let i=0;i<25;i++){
  const id=randomUUID(),seats=roster.slice(i*4,i*4+4).map(uid=>({uid}));ids.push(id);
  await writer.query("INSERT INTO lg_p5p_game.rooms(room_id,mode,seats,game_state,deadline_ms,status,lease_owner,lease_epoch,lease_until) VALUES($1,'free',$2,'{}',$3,'playing',$4,1,clock_timestamp()+interval '25 seconds')",[id,JSON.stringify(seats),Date.now()+120000,owner]);
 }
 async function runCase(max,phaseMs,holdMs){
  await writer.query("UPDATE lg_p5p_game.rooms SET lease_owner=$1,lease_epoch=1,lease_until=clock_timestamp()+interval '25 seconds'",[owner]);
  const pool=new Pool({connectionString:dsn.href,max,connectionTimeoutMillis:3000,statement_timeout:1500});
  try{
   const rooms=new Map(ids.map(id=>[id,{id,leaseEpoch:1,game:{over:false}}])), waits=[],halts=[];
   const adapter={connect:()=>pool.connect(),query:async(...args)=>{
    const start=performance.now(),client=await pool.connect();waits.push(performance.now()-start);
    try {await sleep(holdMs);return await client.query(...args);}finally{client.release();}
   }};
   const store={renewRoomLease:createRoomLeaseStore(adapter).renew};
   const fn=make(store,rooms,owner,10000,30000,leaseBarrier,(r,why)=>{r.halted=true;halts.push({id:r.id,why});},false,
    cb=>({cb}),()=>{});
   // Hold all slots for one second, but do not mutate production or simulate the SQL result.
   const held=await Promise.all(Array.from({length:max},()=>pool.connect()));
   const release=sleep(1000).then(()=>held.forEach(c=>c.release()));
   await Promise.all([...rooms.values()].map(async(r,i)=>{fn(r,0);if(i*phaseMs)await sleep(i*phaseMs);await r.leaseTimer.cb();}));
   await release;
   const remains=await writer.query("SELECT min(extract(epoch FROM lease_until-clock_timestamp())*1000)::int AS ms FROM lg_p5p_game.rooms WHERE room_id=ANY($1::uuid[])",[halts.map(h=>h.id)]);
   assert(halts.every(h=>/LEASE_RENEW_FAILED.*timeout exceeded/.test(h.why)));
   return {max,phaseMs,holdMs,renewed:waits.length,halts:halts.length,maxCheckoutMs:Math.round(Math.max(...waits)),minimumHaltedDbLeaseRemainingMs:remains.rows[0].ms};
  } finally{await pool.end();}
 }
 const quick=await runCase(2,0,0), aligned=await runCase(2,0,230), spread=await runCase(2,110,230), three=await runCase(3,0,230);
 assert.equal(quick.halts,0);
 assert(aligned.halts>=6&&aligned.minimumHaltedDbLeaseRemainingMs>15000);
 assert.equal(spread.halts,0);assert.equal(three.halts,0);
 const s=createRoomLeaseStore({query:(...a)=>writer.query(...a),connect:()=>{throw Error('not used');}});
 assert.equal(await s.renew(ids[0],other,1,30),false);
 await writer.query("UPDATE lg_p5p_game.rooms SET lease_until=clock_timestamp()-interval '1 second' WHERE room_id=$1",[ids[0]]);
 assert.equal(await s.renew(ids[0],owner,1,30),false);
 t.diagnostic('RENEW_SCOPED_PG17 '+JSON.stringify({quick,aligned,spread,three,wrongOwnerRejected:true,expiredRejected:true}));
});
