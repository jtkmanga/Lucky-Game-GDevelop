'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {Client,Pool}=require('pg'),{randomUUID,randomBytes}=require('node:crypto');
const {setTimeout:sleep}=require('node:timers/promises'),{performance}=require('node:perf_hooks'),path=require('node:path');
const root=path.resolve(process.env.LUCKY_REHEARSAL_RUNTIME);
const {render}=require(path.join(root,'../catalog/render-catalog.cjs'));
const {createRoomLeaseStore}=require(path.join(root,'backend/supabase/room-lease-store.cjs'));
const rules=require(path.join(root,'backend/railway/multi-board-rules.cjs'));
const {run,role}=require(path.join(root,'compiled-run.json'));
const u=new URL(process.env.LUCKY_CATALOG_OPERATOR_URL);
a.equal(u.hostname,'127.0.0.1');a.equal(u.pathname,'/lucky_catalog_qa');a.equal(u.username,'lucky_catalog_operator');
const stats=xs=>{
 if(!xs.length)return null;
 const ys=xs.toSorted((a,b)=>a-b),q=p=>+ys[Math.ceil(ys.length*p)-1].toFixed(3);
 return {n:xs.length,p50:q(.5),p95:q(.95),max:q(1)};
};
test('measure exact private cap and fenced turn path on disposable PG17',{timeout:65000},async t=>{
 const op=new Client({connectionString:u.href});await op.connect();t.after(()=>op.end());
 const roster=Array.from({length:100},()=>randomUUID());
 await op.query(render({run,ref:'tpwmcozkzlvolehozzri',db:'lucky_catalog_qa',uids:roster},'prepare').sql);
 const pass=randomBytes(20).toString('hex'),exp=(await op.query('SELECT expiry FROM lg_p5p_scope.marker')).rows[0].expiry.toISOString();
 await op.query(`ALTER ROLE ${role} LOGIN PASSWORD '${pass}' VALID UNTIL '${exp}'`);
 const dsn=new URL(u.href);dsn.username=role;dsn.password=pass;
 const pool=new Pool({connectionString:dsn.href,max:16,connectionTimeoutMillis:1100});t.after(()=>pool.end());
 const ops=createRoomLeaseStore(pool), rooms=[], ownerId=randomUUID();
 const game=rules.create(['one','two','three','four']);
 for(let k=0;k<25;k++){
  const roomId=randomUUID(),relay=randomUUID(),seats=roster.slice(k*4,k*4+4).map(uid=>({uid}));
  for(const {uid} of seats)await pool.query('INSERT INTO lg_p5p_game.players(uid,display_name,name_key) VALUES($1,$2::text,$2::text)',[uid,'qa-'+uid]);
  await pool.query("INSERT INTO lg_p5p_game.rooms(room_id,mode,seats,game_state,deadline_ms,status) VALUES ($1,'free',$2,$3,$4,'playing')",[roomId,JSON.stringify(seats),game,Date.now()+70000]);
  const {leaseEpoch}=await ops.acquire(roomId,ownerId,120);
  await pool.query('INSERT INTO lg_p5p_relay.connections(room_id,uid,generation) VALUES($1,$2,$3)',[roomId,seats[0].uid,relay]);
  rooms.push({roomId,ownerId,leaseEpoch,relay,uid:seats[0].uid,rev:0});
 }
 let expected=0;
 for(const [via,pace,extraHoldMs] of [['direct','staggered',0],['relay','staggered',0],['direct','burst',0],['relay','burst',0],['relay','staggered',10],['relay','staggered',20],['relay','burst',20]]){
  const values={checkout:[],receipt:[],delete:[],commit:[],holdLower:[],turn:[],dispatchDelay:[]}, locks={polls:0,transactionWaits:0,tupleWaits:0,blockedPolls:0,maxConcurrent:0};
  let active=true, sampleError;
  const observer=(async()=>{while(active){
   const {rows:[v]}=await op.query(`SELECT count(*) FILTER (WHERE wait_event='transactionid')::int AS tx,
    count(*) FILTER (WHERE wait_event='tuple')::int AS tuple
    FROM pg_stat_activity WHERE usename=$1 AND wait_event_type='Lock' AND query LIKE '%INSERT INTO lg_p5p_game.turn_receipts%'`,[role]);
   locks.polls++;locks.transactionWaits+=v.tx;locks.tupleWaits+=v.tuple;
   locks.blockedPolls+=+(v.tx+v.tuple>0);locks.maxConcurrent=Math.max(locks.maxConcurrent,v.tx+v.tuple);
   await sleep(4);
  }})().catch(e=>{sampleError=e;});
  const store=createRoomLeaseStore({query:pool.query.bind(pool),async connect(){
   const start=performance.now(),c=await pool.connect();values.checkout.push(performance.now()-start);
   let receiptEnd;
   return {release:c.release.bind(c),async query(sql,...params){
    const start=performance.now(),out=await c.query(sql,...params),end=performance.now();
    if(sql.includes('INSERT INTO lg_p5p_game.turn_receipts')){
     values.receipt.push(end-start);receiptEnd=end;
     if(extraHoldMs)await sleep(extraHoldMs);
    }else if(sql.startsWith('DELETE FROM lg_p5p_relay.commands'))values.delete.push(end-start);
    else if(sql==='COMMIT'){values.commit.push(end-start);values.holdLower.push(start-receiptEnd);}
    return out;
   }};
  }});
  const target=240, tick=performance.now(), inflight=new Set(), errors=[];
  try{
   const width=pace==='burst'?12:1;
   for(let i=0;i<target;i+=width){
    const at=tick+1000*i/48;await sleep(Math.max(0,at-performance.now()));
    for(let j=0;j<width;j++){
     const r=rooms[(i+j)%25];
     if(inflight.has(r))throw Error('fixture dispatch exceeded one outstanding turn per room');
     inflight.add(r);
     void (async()=>{
      const pre=performance.now();values.dispatchDelay.push(pre-at);
      if(via==='relay')await pool.query('INSERT INTO lg_p5p_relay.commands(room_id,uid,generation,owner_id,lease_epoch,revision) VALUES($1,$2,$3,$4,$5,$6)',[r.roomId,r.uid,r.relay,ownerId,r.leaseEpoch,r.rev]);
      const begin=performance.now();
      const n=await store.commitFencedTurn({roomId:r.roomId,ownerId,leaseEpoch:r.leaseEpoch,expectedRevision:r.rev,game,deadlineMs:Date.now()+20000,
       receipt:{type:'roll',actorIndex:0,dice:3,outcome:{type:'normal',reward:0}},relay:via==='relay'?r.relay:null});
      a.equal(n,r.rev+1);r.rev=n;values.turn.push(performance.now()-begin);
     })().catch(e=>errors.push(e)).finally(()=>inflight.delete(r));
    }
   }
  }finally{while(inflight.size)await sleep(5);active=false;await observer;}
  if(sampleError)throw sampleError;if(errors.length)throw errors[0];
  a.equal(values.turn.length,target);expected+=target;
  const {rows:[actual]}=await op.query(`SELECT (SELECT used FROM lg_p5p_scope.receipt_budget)::int AS used,
    (SELECT count(*) FROM lg_p5p_game.turn_receipts)::int AS receipts,(SELECT sum(revision) FROM lg_p5p_game.rooms)::int AS revisions,
    (SELECT count(*) FROM lg_p5p_relay.commands)::int AS remaining_mail`);
  a.deepEqual(actual,{used:expected,receipts:expected,revisions:expected,remaining_mail:0});
  t.diagnostic('RECEIPT_LOCK '+JSON.stringify({via,pace,extraHoldMs,targetPerSecond:48,transactions:target,elapsedMs:+(performance.now()-tick).toFixed(3),locks,
   ms:Object.fromEntries(Object.entries(values).map(([k,v])=>[k,stats(v)])),actual}));
 }
});
