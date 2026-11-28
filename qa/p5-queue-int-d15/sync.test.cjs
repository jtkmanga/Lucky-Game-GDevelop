'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {Pool}=require('pg');
const {fork}=require('node:child_process');
const {randomBytes}=require('node:crypto');
const {once,EventEmitter}=require('node:events');
const {WebSocket}=require('ws');
const {setTimeout:delay}=require('node:timers/promises');
const {performance}=require('node:perf_hooks');
const db=new URL(process.env.LUCKY_QA_DATABASE_URL);
assert.equal(db.hostname,'127.0.0.1');assert.equal(db.pathname,'/lucky_queue_qa');
const uid=n=>'00000000-0000-4000-8000-'+String(n+1).padStart(12,'0');

async function within(p,ms,label){
 const ac=new AbortController();
 try{return await Promise.race([p,delay(ms,null,{signal:ac.signal}).then(()=>{throw Error(label);})]);}
 finally{ac.abort();}
}
async function fixture(t,{size=5,offset=0,loseAck=false,watchRace=false}={}){
 const tickets=Array.from({length:size},()=>randomBytes(32).toString('hex'));
 const pool=new Pool({connectionString:db.toString()});
 t.after(()=>pool.end());
 await pool.query('INSERT INTO auth.users SELECT unnest($1::uuid[])',[tickets.map((_,i)=>uid(offset+i))]);
 const root=path.resolve(__dirname,'../..');
 async function worker(){
  const child=fork(path.join(root,'railway-runtime/backend/railway/secure-server.cjs'),[],{
   execArgv:['--require',path.join(__dirname,'preload.cjs')],
   env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,PORT:'0',DATABASE_URL:process.env.LUCKY_QA_WORKER_URL,LUCKY_QA_WORKER_URL:process.env.LUCKY_QA_WORKER_URL,
    LUCKY_QA_RX_MS:process.env.LUCKY_QA_RX_MS,LUCKY_QA_MEASURE_RTT:process.env.LUCKY_QA_MEASURE_RTT,LUCKY_QA_LOSE_ALLOC_ACK:loseAck?'1':'0',LUCKY_QA_WATCH_INTERLEAVING:watchRace?'1':'0',LUCKY_QA_TICKETS:JSON.stringify(Object.fromEntries(tickets.map((ticket,i)=>[ticket,uid(offset+i)])))},
   stdio:['ignore','pipe','pipe','ipc']
  });
  const end=once(child,'exit');let log='';
  for(const stream of [child.stderr,child.stdout])stream.on('data',x=>{log=(log+x).slice(-3000);});
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await within(end,3500,'shutdown timeout').catch(()=>child.kill('SIGKILL'));}await end;});
  const [{port}]=await within(Promise.race([once(child,'message'),end.then(()=>{throw Error(log);})]),5000,'listener missing');
  assert.equal((await fetch('http://127.0.0.1:'+port+'/health',{signal:AbortSignal.timeout(1800)})).status,200);
  const stats=async()=>{
   const got=once(child,'message');child.send({op:'rtt-metrics'});
   const [res]=await within(got,2500,'metrics missing');assert.equal(res.op,'rtt-metrics');return res.metrics;
  };
  async function control(op){
   const got=once(child,'message');child.send({op});
   const [res]=await within(got,2500,'control ack missing');assert.equal(res.op,op);
  }
  const signal=async op=>{
   let cb;const p=new Promise(resolve=>{cb=m=>{if(m.op===op)resolve(m);};child.on('message',cb);});
   try{return await within(p,7000,'watch interleaving signal missing: '+op);}
   finally{child.off('message',cb);}
  };
  return {port,pid:child.pid,log:()=>log,stats,control,signal,stop:async()=>{child.kill('SIGTERM');await within(end,4000,'worker did not stop');}};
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


test('2+2 fresh joins form one shared Free4 room; all original sockets play and synchronize', {timeout:18000},async t=>{
 const {a,b,pool,connect}=await fixture(t,{size:6});
 const sockets=[];
 // A canceled entry must never consume one of the shared seats.
 const cancelled=await connect(b,4);cancelled.join();
 await cancelled.wait(x=>x.type==='waiting');await delay(125);
 cancelled.send({type:'cancel'});
 await cancelled.wait(x=>x.type==='cancelled');
 for(let i=0;i<3;i++){
  const socket=await connect(i<2?a:b,i);sockets.push(socket);socket.join();
  await socket.wait(x=>x.type==='waiting');
 }
 await delay(250);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM game.rooms')).rows[0].n,0);
 const fourth=await connect(b,3);sockets.push(fourth);fourth.join();
 const started=await Promise.all(sockets.map(c=>c.wait(m=>m.event?.type==='start',6500)
  .catch(e=>{throw Error(e.message+' | '+a.log()+' | '+b.log());})));
 const room=started[0].roomId;
 assert.deepEqual(started.map(x=>[x.roomId,x.revision,x.seat]),sockets.map((_,i)=>[room,0,i]));
 assert.deepEqual((await pool.query('SELECT seats FROM game.rooms')).rows.map(r=>r.seats.map(x=>x.uid)),
  [[0,1,2,3].map(uid)]);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM qa_durable_match.waiting')).rows[0].n,0);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM qa_durable_match.seats WHERE room_id=$1 AND generation IS NOT NULL',[room])).rows[0].n,4);
 await delay(125);
 for(let actor=0;actor<4;actor++){
  sockets[actor].send({type:'roll'});
  const rev=actor+1;
  const packets=await Promise.all(sockets.map(c=>c.wait(m=>m.event?.type==='roll'&&m.revision===rev,5200)
   .catch(e=>{throw Error(e.message+' | '+a.log()+' | '+b.log());})));
  packets.forEach((x,i)=>{
   assert.equal(x.roomId,room);assert.equal(x.seat,i);assert.equal(x.event.actor,actor);
   assert.deepEqual(x.game,packets[0].game);
  });
 }
 const receipts=await pool.query('SELECT revision::int,actor_index FROM game.turn_receipts WHERE room_id=$1 ORDER BY revision',[room]);
 assert.deepEqual(receipts.rows,Array.from({length:4},(_,i)=>({revision:i+1,actor_index:i})));
 // Reconnect one player to the other process after the full rotation.
 const closed=once(sockets[0].ws,'close');sockets[0].ws.close();await within(closed,2000,'close missing');
 const resumed=await connect(b,0);resumed.join(room);
 const msg=await resumed.wait(x=>x.event?.type==='resume');
 assert.deepEqual([msg.roomId,msg.seat,msg.revision],[room,0,4]);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM game.rooms')).rows[0].n,1);
 t.diagnostic('fresh 2+2 split, one durable room, all four original sockets played, reconnect kept room and seat');
});

test('100 fresh sockets on two servers share 25 rooms and all actors roll', {timeout:32000},async t=>{
 const {a,b,pool,connect}=await fixture(t,{size:100,offset:100});
 const groups=[],src=process.hrtime.bigint();
 for(let g=0;g<25;g++){
  const sockets=[];
  // Sequential group admission gives each assertion a deterministic FIFO
  // roster, but every group joins the actual common queue from both sides.
  for(let i=0;i<4;i++){
   const c=await connect((g+i)%2?a:b,4*g+i);sockets.push(c);c.join();
   if(i<3)await c.wait(x=>x.type==='waiting');
  }
  const start=await Promise.all(sockets.map(c=>c.wait(x=>x.event?.type==='start',4500)
   .catch(e=>{throw Error(e.message+' | '+a.log()+' | '+b.log());})));
  const room=start[0].roomId;
  start.forEach((r,i)=>assert.deepEqual([r.roomId,r.seat,r.revision],[room,i,0]));
  groups.push({room,sockets});
 }
 const opened=()=>groups.flatMap(g=>g.sockets).filter(c=>c.ws.readyState===WebSocket.OPEN).length;
 assert.equal(opened(),100);assert.equal(new Set(groups.map(g=>g.room)).size,25);
 await delay(150);
 for(let actor=0;actor<4;actor++){
  for(const {sockets} of groups)sockets[actor].send({type:'roll'});
  await Promise.all(groups.map(async({room,sockets})=>{
   const packets=await Promise.all(sockets.map(c=>c.wait(x=>x.event?.type==='roll'&&x.revision===actor+1,6500)
    .catch(e=>{throw Error(e.message+' | '+a.log()+' | '+b.log());})));
   packets.forEach((x,i)=>{
    assert.deepEqual([x.roomId,x.seat,x.event.actor],[room,i,actor]);assert.deepEqual(x.game,packets[0].game);
   });
  }));
  assert.equal(opened(),100);
 }
 const summary=await pool.query(`SELECT revision::int,actor_index,count(*)::int AS n
  FROM game.turn_receipts WHERE room_id=ANY($1::uuid[]) GROUP BY revision,actor_index ORDER BY revision`,[groups.map(g=>g.room)]);
 assert.deepEqual(summary.rows,Array.from({length:4},(_,i)=>({revision:i+1,actor_index:i,n:25})));
 const unique=await pool.query(`SELECT count(*)::int n,count(DISTINCT uid)::int u,count(DISTINCT room_id)::int r
 FROM qa_durable_match.seats WHERE room_id=ANY($1::uuid[])`,[groups.map(g=>g.room)]);
 assert.deepEqual(unique.rows,[{n:100,u:100,r:25}]);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM qa_durable_match.waiting')).rows[0].n,0);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM qa_roll_relay.commands')).rows[0].n,0);
 t.diagnostic('fresh 100 simultaneous connections / 25 shared rooms / 100 roll receipts / 400 turn snapshots; local burst '+Math.round(Number(process.hrtime.bigint()-src)/1e6)+'ms');
});

test('two workers recover one committed allocation when its acknowledgement disappears', {timeout:10000},async t=>{
 const {a,b,pool,connect}=await fixture(t,{size:4,offset:300,loseAck:true});
 const sockets=[];
 for(let i=0;i<4;i++){
  const c=await connect(i%2?a:b,i);sockets.push(c);c.join();
  if(i<3)await c.wait(x=>x.type==='waiting');
 }
 const starts=await Promise.all(sockets.map(c=>c.wait(x=>x.event?.type==='start',5000)
  .catch(e=>{throw Error(e.message+' | '+a.log()+' | '+b.log());})));
 const log=a.log()+b.log();
 assert.equal(log.split('QA_LOST_ALLOCATION_COMMIT_ACK').length,2);
 assert.ok(log.includes('MATCH_OUTCOME_UNKNOWN'));
 assert.equal(new Set(starts.map(x=>x.roomId)).size,1);
 const assigned=await pool.query(`SELECT count(*)::int n,count(DISTINCT uid)::int u,count(DISTINCT room_id)::int r
  FROM qa_durable_match.seats WHERE uid=ANY($1::uuid[])`,[[300,301,302,303].map(uid)]);
 assert.deepEqual(assigned.rows,[{n:4,u:4,r:1}]);
 assert.deepEqual(starts.map(x=>x.seat),[0,1,2,3]);
});

test('waiting sockets survive a contended allocator and recover one full room',
 {timeout:18000},async t=>{
 const offset=2100;
 const {a,b,pool,connect}=await fixture(t,{size:4,offset});
 const clients=[];
 for(let i=0;i<3;i++){
  const x=await connect(i%2?a:b,i);clients.push(x);x.join();
  await x.wait(m=>m.type==='waiting');
 }
 const lock=await pool.connect();
 let held=false,released;
 try{
  await lock.query('BEGIN');held=true;
  await lock.query('SELECT pg_advisory_xact_lock(451750,1282)');
  const last=await connect(a,3);clients.push(last);last.join();
  await delay(2250);
  assert.ok(clients.every(c=>c.ws.readyState===WebSocket.OPEN&&!c.msgs.some(m=>m.type==='state')));
  await lock.query('COMMIT');held=false;released=Date.now();
 }finally{if(held)await lock.query('ROLLBACK').catch(()=>{});lock.release();}
 const result=await Promise.all(clients.map(c=>c.wait(m=>m.type==='state',5500)));
 const room=result[0].roomId;
 assert.deepEqual(result.map(m=>[m.roomId,m.revision,m.seat]),[0,1,2,3].map(i=>[room,0,i]));
 const match=await pool.query(`SELECT room_id FROM game.rooms WHERE seats @>
  jsonb_build_array(jsonb_build_object('uid',$1::text))`,[uid(offset)]);
 assert.deepEqual(match.rows,[{room_id:room}]);
 assert.equal((await pool.query('SELECT count(*)::int n FROM game.turn_receipts WHERE room_id=$1',[room])).rows[0].n,0);
 t.diagnostic('held real lock 2250ms; sockets remained open and started the only FIFO room '+(Date.now()-released)+'ms after release');
});

test('RTT replay measures exact join, formation, state and advisory lock phases',
 {timeout:75000,skip:process.env.LUCKY_QA_MEASURE_RTT!=='1'},async t=>{
 const offset=2500,size=24;
 const {a,b,pool,connect}=await fixture(t,{size,offset});
 const samples={total:[],joinToPreparing:[],preparingToState:[],fourthToAllState:[]};
 const rooms=[];
 for(let k=0;k<size/4;k++){
  const clients=[],sent=[];
  for(let i=0;i<4;i++){
   const c=await connect((k+i)%2?a:b,4*k+i);clients.push(c);sent.push(performance.now());c.join();
   if(i<3)await c.wait(x=>x.type==='waiting',6500);
  }
  const states=await Promise.all(clients.map(c=>c.wait(x=>x.event?.type==='start',12500)
   .catch(e=>{throw Error(e.message+' | '+a.log()+' | '+b.log());})));
  const room=states[0].roomId;rooms.push(room);
  assert.deepEqual(states.map(m=>[m.roomId,m.revision,m.seat]),[0,1,2,3].map(i=>[room,0,i]));
  states.forEach((m,i)=>{
   const c=clients[i],preparing=c.msgs.find(x=>x.type==='waiting'&&x.preparing);
   assert.ok(preparing);
   const bound=c.arrival.get(preparing),end=c.arrival.get(m);
   samples.total.push(end-sent[i]);samples.joinToPreparing.push(bound-sent[i]);samples.preparingToState.push(end-bound);
  });
  samples.fourthToAllState.push(Math.max(...states.map((m,i)=>clients[i].arrival.get(m)))-sent[3]);
 }
 assert.equal(new Set(rooms).size,size/4);
 const result=await pool.query('SELECT count(*)::int n,count(DISTINCT uid)::int u FROM qa_durable_match.seats WHERE room_id=ANY($1::uuid[])',[rooms]);
 assert.deepEqual(result.rows,[{n:size,u:size}]);
 const snapshot=await Promise.all([a.stats(),b.stats()]);
 function summary(values){const ordered=values.sort((a,b)=>a-b);if(!ordered.length)return null;
  const get=p=>Math.round(ordered[Math.ceil(p*ordered.length)-1]);return {n:ordered.length,p50:get(.5),p95:get(.95),max:get(1)};}
 const timeline=Object.fromEntries(Object.entries(samples).map(([k,v])=>[k,summary(v)]));
 const errors={};
 for(const s of snapshot)for(const [k,n] of Object.entries(s.queryErrors))errors[k]=(errors[k]||0)+n;
 t.diagnostic('RTT_RESULT '+JSON.stringify({delay:Number(process.env.LUCKY_QA_RX_MS),rooms:rooms.length,players:size,timeline,
  lockWait:summary(snapshot.flatMap(s=>s.waitMs)),lockHold:summary(snapshot.flatMap(s=>s.heldMs)),
  acquired:snapshot.reduce((n,s)=>n+s.acquired,0),deferred:snapshot.reduce((n,s)=>n+s.deferred,0),errors}));
});

test('registration settling during watch is not mistaken for an expired socket',{timeout:16000},async t=>{
 const {a,b,pool,connect}=await fixture(t,{watchRace:true,size:4,offset:700});
 const roster=[700,701,702,703].map(uid);
 const c0=await connect(a,0),c1=await connect(a,1);
 c0.join();await c0.wait(x=>x.type==='waiting');
 await a.control('watch-race-arm');
 const blocked=a.signal('watch-race-snapshot');
 const blockedRegister=a.signal('watch-race-register-blocked');
 c1.join();await blockedRegister;assert.equal((await blocked).n,1);
 await a.control('watch-race-release-register');await c1.wait(x=>x.type==='waiting');
 assert.equal((await pool.query('SELECT count(*)::int n FROM qa_durable_match.waiting WHERE uid=ANY($1::uuid[])',[roster])).rows[0].n,2);
 await a.control('watch-race-release');
 await delay(250);assert.equal(c1.ws.readyState,WebSocket.OPEN,'newly registered socket closed from a stale watch snapshot');
 const c2=await connect(b,2);c2.join();await c2.wait(x=>x.type==='waiting');
 const c3=await connect(b,3);c3.join();
 const sockets=[c0,c1,c2,c3];
 const frames=await Promise.all(sockets.map(c=>c.wait(m=>m.type==='state'&&m.event?.type==='start',6000)));
 const room=frames[0].roomId;
 assert.deepEqual(frames.map(m=>[m.roomId,m.seat,m.revision]),sockets.map((_,i)=>[room,i,0]));
 const persisted=await pool.query(`SELECT room_id,seats FROM game.rooms r WHERE EXISTS(
   SELECT FROM jsonb_array_elements(r.seats) s WHERE s->>'uid'=ANY($1::text[]))`,[roster]);
 assert.deepEqual(persisted.rows.map(r=>[r.room_id,r.seats.map(s=>s.uid)]),[[room,roster]]);
});
