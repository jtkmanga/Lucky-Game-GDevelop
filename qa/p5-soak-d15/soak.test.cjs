'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {Pool}=require('pg');
const {fork}=require('node:child_process');
const {randomBytes}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {once,EventEmitter}=require('node:events');
const {WebSocket}=require('ws');
const {setTimeout:delay}=require('node:timers/promises');
const db=new URL(process.env.LUCKY_QA_DATABASE_URL);
assert.equal(db.hostname,'127.0.0.1');assert.equal(db.pathname,'/lucky_queue_qa');
const uid=n=>'00000000-0000-4000-8000-'+String(n+1).padStart(12,'0');

async function within(p,ms,label){
 const ac=new AbortController();
 try{return await Promise.race([p,delay(ms,null,{signal:ac.signal}).then(()=>{throw Error(label);})]);}
 finally{ac.abort();}
}
async function fixture(t,{size=5,offset=0}={}){
 const tickets=Array.from({length:size},()=>randomBytes(32).toString('hex'));
 const pool=new Pool({connectionString:db.toString()});
 t.after(()=>pool.end());
 await pool.query('INSERT INTO auth.users SELECT unnest($1::uuid[])',[tickets.map((_,i)=>uid(offset+i))]);
 const root=path.resolve(__dirname,'../..');
 async function worker(){
  const child=fork(path.join(root,'railway-runtime/backend/railway/secure-server.cjs'),[],{
   execArgv:['--require',path.join(__dirname,'preload.cjs')],
   env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,PORT:'0',DATABASE_URL:process.env.LUCKY_QA_WORKER_URL,LUCKY_QA_WORKER_URL:process.env.LUCKY_QA_WORKER_URL,
    LUCKY_QA_TICKETS:JSON.stringify(Object.fromEntries(tickets.map((ticket,i)=>[ticket,uid(offset+i)])))},
   stdio:['ignore','pipe','pipe','ipc']
  });
  const end=once(child,'exit');let log='';
  for(const stream of [child.stderr,child.stdout])stream.on('data',x=>{log=(log+x).slice(-3000);});
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await within(end,3500,'shutdown timeout').catch(()=>child.kill('SIGKILL'));}await end;});
  const [{port}]=await within(Promise.race([once(child,'message'),end.then(()=>{throw Error(log);})]),5000,'listener missing');
  assert.equal((await fetch('http://127.0.0.1:'+port+'/health',{signal:AbortSignal.timeout(1800)})).status,200);
  return {port,pid:child.pid,log:()=>log,stats:async()=>{const event=once(child,'message');child.send({op:'qa-stats'});const [m]=await within(event,2000,'worker stats missing');assert.equal(m.op,'qa-stats');return m.metrics;},stop:async()=>{child.kill('SIGTERM');await within(end,4000,'worker did not stop');}};
 }
 async function connect(w,i){
  const ws=new WebSocket('ws://127.0.0.1:'+w.port+'/ws');
  t.after(()=>ws.terminate());ws.on('error',()=>{});
  const msgs=[],arrival=new WeakMap(),e=new EventEmitter();
  ws.on('message',x=>{const m=JSON.parse(x);arrival.set(m,performance.now());msgs.push(m);e.emit('changed');});
  await within(once(ws,'open'),3000,'could not open /ws');
  return {ws,msgs,arrival,send:msg=>ws.send(JSON.stringify(msg)),join:room=>ws.send(JSON.stringify({
   type:'join',mode:'free',name:'QA '+offset+' '+i,accessToken:tickets[i],...(room?{resumeRoomId:room}:{})
  })),wait:async(predicate,ms=4000)=>{
   if(msgs.some(predicate))return msgs.find(predicate);
   let cb;const p=new Promise(resolve=>{cb=()=>{const msg=msgs.find(predicate);if(msg)resolve(msg);};e.on('changed',cb);});
   try{return await within(p,ms,'packet not received for player '+i+': '+JSON.stringify(msgs.map(m=>[m.type,m.event?.type,m.revision]).slice(-10)));}
   finally{e.off('changed',cb);}
  }};
 }
 const a=await worker(),b=await worker();assert.notEqual(a.pid,b.pid);
 return {a,b,pool,connect,worker};
}


function percent(values){
 assert.ok(values.length>0);
 values.sort((a,b)=>a-b);
 const percentile=p=>Math.round(values[Math.ceil(values.length*p)-1]*100)/100;
 return {n:values.length,p50:percentile(.5),p95:percentile(.95),max:percentile(1)};
}
test('100 Free4 sockets through three real deadlines with 50 cross-listener reconnects', {timeout:120000},async t=>{
 const {a,b,pool,connect}=await fixture(t,{size:100,offset:500});
 const groups=[],queueDelay=[],joinToPreparing=[],preparingToState=[],rollDelay=[],skipLag=[],resumeDelay=[];
 const probes=[];
 const dbStat=async()=> (await pool.query(`SELECT xact_commit::int,blks_hit::int,blks_read::int,deadlocks::int
   FROM pg_stat_database WHERE datname=current_database()`)).rows[0];
 const sample=async()=> (await pool.query(`SELECT count(*)::int AS connections,
    count(*) FILTER(WHERE state='active')::int AS active,
    count(*) FILTER(WHERE wait_event_type='Lock')::int AS lock_wait
    FROM pg_stat_activity WHERE application_name='lucky-p5-soak'`)).rows[0];
 const before=await dbStat();
 let sampling=false,probeError;
 const timer=setInterval(async()=>{
  if(sampling)return;sampling=true;
  try{probes.push(await sample());}catch(e){probeError=e;}finally{sampling=false;}
 },200);
 t.after(()=>clearInterval(timer));
 for(let g=0;g<25;g++){
  const sockets=[],sides=[],entered=[];
  for(let i=0;i<4;i++){
   sides[i]=(g+i)%2?a:b;
   const c=await connect(sides[i],4*g+i);sockets.push(c);entered.push(performance.now());c.join();
   if(i<3)await c.wait(x=>x.type==='waiting');
  }
  const start=await Promise.all(sockets.map((c,i)=>c.wait(x=>x.event?.type==='start',6000)
   .then(m=>{
    const received=c.arrival.get(m);
    const preparing=c.msgs.find(x=>x.type==='waiting'&&x.preparing===true);
    assert.ok(preparing,'shared room must signal forming first');
    const bound=c.arrival.get(preparing);
    queueDelay.push(received-entered[i]);
    joinToPreparing.push(bound-entered[i]);
    preparingToState.push(received-bound);
    return m;
   })));
  const room=start[0].roomId;
  start.forEach((r,i)=>assert.deepEqual([r.roomId,r.seat,r.revision],[room,i,0]));
  groups.push({room,sockets,sides,last:start[0]});
 }
 const opened=()=>groups.flatMap(g=>g.sockets).filter(c=>c.ws.readyState===WebSocket.OPEN).length;
 assert.equal(opened(),100);assert.equal(new Set(groups.map(g=>g.room)).size,25);
 const soakStart=performance.now();
 await delay(160);
 async function wave(kind,actor,rev){
  await Promise.all(groups.map(async({room,sockets,last},g)=>{
   const start=performance.now();
   if(kind==='roll')sockets[actor].send({type:'roll'});
   const results=await Promise.all(sockets.map(c=>c.wait(x=>x.event?.type===kind&&x.revision===rev,
     kind==='roll'?6000:25000).then(m=>{
      if(kind==='roll')rollDelay.push(performance.now()-start);
      else skipLag.push(Date.now()-last.deadline);
      return m;
     }).catch(e=>{throw Error(e.message+' | '+a.log()+' | '+b.log());})));
   results.forEach((x,i)=>{
    assert.deepEqual([x.roomId,x.seat,x.revision],[room,i,rev]);
    assert.deepEqual(x.game,results[0].game);assert.deepEqual(x.event,results[0].event);
    assert.equal(x.deadline,results[0].deadline);
   });
   const first=results[0];
   if(kind==='roll')assert.equal(first.event.actor,actor);
   else{
    assert.ok(Date.now()>=last.deadline);
    assert.deepEqual(first.event,{type:'timeout'});
    assert.deepEqual(first.game.players,last.game.players);
   }
   assert.equal(first.game.current,(actor+1)%4);
   groups[g].last=first;
  }));
  assert.equal(opened(),100);
 }
 async function churn(seat){
  // Every room moves one seat. Alternating initial placement keeps this
  // independent of which listener won the shared allocator lock.
  await Promise.all(groups.map(async({room,sockets,sides,last},g)=>{
   const old=sockets[seat].ws, closed=once(old,'close');
   old.close();await within(closed,2000,'expected close');
   sides[seat]=sides[seat]===a?b:a;
   const socket=await connect(sides[seat],4*g+seat);
   const start=performance.now();socket.join(room);
   const resumed=await socket.wait(x=>x.event?.type==='resume',5000);
   resumeDelay.push(performance.now()-start);
   assert.deepEqual([resumed.roomId,resumed.seat,resumed.revision],[room,seat,last.revision]);
   assert.deepEqual(resumed.game,last.game);
   sockets[seat]=socket;
  }));
  assert.equal(opened(),100);
  await delay(130);
 }
 await wave('roll',0,1);
 await wave('timeout',1,2);
 await churn(2);
 await wave('roll',2,3);
 await wave('roll',3,4);
 await wave('timeout',0,5);
 await wave('roll',1,6);
 await churn(3);
 await wave('timeout',2,7);
 await wave('roll',3,8);
 const activeMs=Math.round(performance.now()-soakStart);
 assert.ok(activeMs>=60000);
 const rooms=groups.map(g=>g.room);
 const checks=await pool.query(`SELECT revision::int,actor_index,event_type,count(*)::int n,
    count(DISTINCT room_id)::int rooms,count(*) FILTER(WHERE roll IS NULL)::int no_roll
    FROM game.turn_receipts WHERE room_id=ANY($1::uuid[]) GROUP BY revision,actor_index,event_type ORDER BY revision`,[rooms]);
 assert.deepEqual(checks.rows,['roll','timeout','roll','roll','timeout','roll','timeout','roll'].map((event_type,i)=>
  ({revision:i+1,actor_index:i%4,event_type,n:25,rooms:25,no_roll:event_type==='timeout'?25:0})));
 const states=await pool.query(`SELECT count(*)::int n FROM game.rooms WHERE room_id=ANY($1::uuid[]) AND status='playing' AND revision=8`,[rooms]);
 assert.equal(states.rows[0].n,25);
 const remaining=await pool.query(`SELECT
  (SELECT count(*)::int FROM qa_roll_relay.commands) AS commands,
  (SELECT count(*)::int FROM qa_durable_match.waiting) AS waiting,
  (SELECT count(*)::int FROM qa_roll_relay.connections) AS generations`);
 assert.deepEqual(remaining.rows[0],{commands:0,waiting:0,generations:100});
 clearInterval(timer);
 assert.ifError(probeError);
 const metrics=await Promise.all([a.stats(),b.stats()]);
 const after=await dbStat();
 const summary={activeMs,rooms:25,peakOpen:100,rolls:125,skips:75,resumes:50,matchingSnapshots:800,
  queueMs:percent(queueDelay),rollMs:percent(rollDelay),skipLagMs:percent(skipLag),resumeMs:percent(resumeDelay),
  poolMs:percent(metrics.flatMap(m=>m.pool)),advisoryLockQueryMs:percent(metrics.flatMap(m=>m.locks)),
  optionalLockQueryMs:percent(metrics.flatMap(m=>m.optionalLocks)),
  queueStageMs:{joinToPreparing:percent(joinToPreparing),preparingToState:percent(preparingToState)},
  observerFeedMs:percent(metrics.flatMap(m=>m.observerFeed)),
  startupQueryMs:Object.fromEntries(['startupSeat','startupArm','startupRead'].map(k=>[k,percent(metrics.flatMap(m=>m[k]))])),
  dbDelta:Object.fromEntries(Object.entries(after).map(([k,v])=>[k,v-before[k]])),
  samples:probes.length,peakWorkerConnections:Math.max(...probes.map(x=>x.connections)),
  peakWorkerActive:Math.max(...probes.map(x=>x.active)),lockWaitSamples:probes.filter(x=>x.lock_wait>0).length
 };
 t.diagnostic('SOAK_RESULT '+JSON.stringify(summary));
 assert.ok(summary.queueMs.p95<=1200&&summary.rollMs.p95<=1000&&summary.resumeMs.p95<=1000);
 assert.ok(summary.skipLagMs.max<=2000&&summary.skipLagMs.p50>=0);
 assert.ok(summary.poolMs.p95<=250&&summary.advisoryLockQueryMs.p95<=150);
 assert.ok(summary.samples>=250&&summary.peakWorkerConnections<=10);
 assert.equal(summary.dbDelta.deadlocks,0);
});
