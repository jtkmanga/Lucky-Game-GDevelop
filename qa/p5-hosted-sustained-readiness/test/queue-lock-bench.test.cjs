'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {Client,Pool}=require('pg'),{randomUUID,randomBytes}=require('node:crypto');
const {setTimeout:sleep}=require('node:timers/promises'),{performance}=require('node:perf_hooks'),path=require('node:path');
const root=path.resolve(process.env.LUCKY_REHEARSAL_RUNTIME);
const {render}=require(path.join(root,'../catalog/render-catalog.cjs'));
const {allocator}=require(path.join(root,'backend/railway/shared-free-queue.cjs'));
const {run,role}=require(path.join(root,'compiled-run.json'));
const u=new URL(process.env.LUCKY_CATALOG_OPERATOR_URL), scenario=process.env.LUCKY_QUEUE_SCENARIO;
a.equal(u.hostname,'127.0.0.1');a.equal(u.pathname,'/lucky_catalog_qa');a.equal(u.username,'lucky_catalog_operator');
a.ok(['burst','cohorts'].includes(scenario));
const stats=xs=>{
 if(!xs.length)return null;
 const s=xs.toSorted((a,b)=>a-b),q=p=>+s[Math.ceil(s.length*p)-1].toFixed(3);
 return {count:s.length,mean:+(s.reduce((n,x)=>n+x,0)/s.length).toFixed(3),p50:q(.5),p95:q(.95),max:q(1)};
};
test('measure exact Free4 registration and durable allocation on local PG17',{timeout:25000},async t=>{
 const op=new Client({connectionString:u.href});await op.connect();t.after(()=>op.end());
 const roster=Array.from({length:100},()=>randomUUID()), gens=new Map(roster.map(uid=>[uid,randomUUID()]));
 await op.query(render({run,ref:'tpwmcozkzlvolehozzri',db:'lucky_catalog_qa',uids:roster},'prepare').sql);
 const pass=randomBytes(20).toString('hex'),exp=(await op.query('SELECT expiry FROM lg_p5p_scope.marker')).rows[0].expiry.toISOString();
 await op.query(`ALTER ROLE ${role} LOGIN PASSWORD '${pass}' VALID UNTIL '${exp}'`);
 const dsn=new URL(u.href);dsn.username=role;dsn.password=pass;
 const pool=new Pool({connectionString:dsn.href,max:2,connectionTimeoutMillis:1000});t.after(()=>pool.end());
 const warm=await Promise.all([pool.connect(),pool.connect()]);warm.forEach(c=>c.release());
 for(const [i,uid] of roster.entries()){
  await pool.query('INSERT INTO lg_p5p_game.players(uid,display_name,name_key) VALUES($1,$2::text,$2::text)',[uid,'qa-'+String(i).padStart(3,'0')]);
 }
 const timing={register:[],allocate:[],deferred:[],empty:[]}, fifo=[],created=[],assignedAt=new Map();
 const owners=Array.from({length:2},()=>allocator({query:pool.query.bind(pool),async connect(){
  const begun=performance.now(),c=await pool.connect(),checkout=performance.now()-begun;
  let kind,lockMs,acquired,room;
  return {release:c.release.bind(c),async query(sql,...params){
   const start=performance.now(),out=await c.query(sql,...params),end=performance.now();
   if(sql.startsWith('SELECT pg_advisory_xact_lock')){
    kind='register';lockMs=end-start;acquired=end;
   }else if(sql.startsWith('SELECT pg_try_advisory_xact_lock')){
    kind=out.rows[0].acquired?'empty':'deferred';lockMs=end-start;
    if(kind==='empty')acquired=end;
   }else if(sql.startsWith('WITH prior AS MATERIALIZED')){
    fifo.push(params[0][0]);
   }else if(sql.startsWith('INSERT INTO lg_p5p_game.rooms')&&out.rowCount===1){
    kind='allocate';room={id:params[0][0],members:JSON.parse(params[0][2]).map(x=>x.uid)};created.push(room);
   }else if(sql==='COMMIT'){
    a.ok(timing[kind]);timing[kind].push({checkout,lockMs,hold:acquired===undefined?null:end-acquired});
    if(room)for(const uid of room.members){a.ok(!assignedAt.has(uid));assignedAt.set(uid,end);}
   }
   return out;
  }};
 }},randomUUID()));
 const start=performance.now();
 const arrival=Object.fromEntries(roster.map((uid,i)=>[uid,scenario==='burst'?0:Math.floor(i/20)*500]));
 const loop=async(owner,side)=>{
  const arrivals=roster.filter((_,i)=>i%2===side);let consumed=0;
  while(assignedAt.size<100){
   await sleep(100);
   a.ok(performance.now()-start<15000,'bounded queue benchmark timeout');
   for(let i=0;i<8&&consumed<arrivals.length;i++){
    const uid=arrivals[consumed];
    if(performance.now()-start<arrival[uid])break;
    a.deepEqual(await owner.register(uid,'free',gens.get(uid)),{state:'waiting'});consumed++;
   }
   if(created.length<25){
    const result=await owner.allocate('free',randomUUID());
    a.ok(result===null||result.deferred===true||result.replay===false);
   }
  }
 };
 const loops=await Promise.allSettled(owners.map(loop));
 for(const result of loops)if(result.status==='rejected')throw result.reason;
 a.equal(fifo.length,100);a.equal(timing.register.length,100);a.equal(timing.allocate.length,25);
 a.deepEqual(created.flatMap(r=>r.members),fifo);
 const {rows:[db]}=await op.query(`SELECT
   (SELECT count(*) FROM lg_p5p_game.rooms WHERE status='playing' AND lease_epoch=1 AND revision=0 AND deadline_ms IS NULL)::int AS rooms,
   (SELECT count(*) FROM lg_p5p_queue.seats)::int AS seats,
   (SELECT count(*) FROM lg_p5p_queue.waiting)::int AS waiting,
   (SELECT count(*) FROM lg_p5p_game.turn_receipts)::int AS receipts`);
 a.deepEqual(db,{rooms:25,seats:100,waiting:0,receipts:0});
 const {rows:seats}=await op.query('SELECT uid,room_id,generation,seat FROM lg_p5p_queue.seats');
 a.deepEqual(seats.map(({uid,room_id,generation,seat})=>[uid,room_id,generation,seat]).toSorted(),
  created.flatMap(({id,members})=>members.map((uid,i)=>[uid,id,gens.get(uid),i])).toSorted());
 const out={scenario,db,
  arrivalToDurableSeatMs:stats(roster.map(uid=>assignedAt.get(uid)-start-arrival[uid])),
  readyByElapsedMs:Object.fromEntries([500,1000,1500,2000,2500,3000].map(mark=>[mark,[...assignedAt.values()].filter(x=>x-start<=mark).length])),
  allDurablyAssignedMs:+(Math.max(...assignedAt.values())-start).toFixed(3),
  timings:Object.fromEntries(Object.entries(timing).map(([k,v])=>[k,{count:v.length,checkout:stats(v.map(x=>x.checkout)),lockQuery:stats(v.map(x=>x.lockMs)),lockAckToCommitAck:stats(v.flatMap(x=>x.hold===null?[]:[x.hold]))}]))};
 t.diagnostic('QUEUE_LOCK '+JSON.stringify(out));
});
