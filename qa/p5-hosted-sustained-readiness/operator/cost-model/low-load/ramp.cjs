'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),{randomBytes,randomUUID}=require('node:crypto');
const fs=require('node:fs'),os=require('node:os'),scopeDir=fs.mkdtempSync(path.join(os.tmpdir(),'lucky-10k-scope-'));
const {fork}=require('node:child_process'),{once}=require('node:events'),{setTimeout:sleep}=require('node:timers/promises');
const {performance,monitorEventLoopDelay}=require('node:perf_hooks');
const {isDeepStrictEqual}=require('node:util');
const {WebSocket}=require('ws'),{Client}=require('pg');
const peerOn=process.env.LUCKY_LOCAL_PEER_PUSH==='1';
const bus=require(path.resolve(process.env.LUCKY_LOCAL_TRACE_TOOLS,'ipc-bus.cjs')).createBus({enabled:peerOn,selective:true,dropEvery:Number(process.env.LUCKY_LOCAL_PEER_DROP||0)});
const root=path.resolve(process.env.LUCKY_LOCAL_RUNTIME),catalogDir=path.resolve(process.env.LUCKY_LOCAL_CATALOG);
const {run,role,runtimeBase}=require(path.join(root,'compiled-run.json'));
const {manifest,tickets}=require(path.join(root,'private-qa-contract.cjs'));
const {render}=require(path.join(catalogDir,'render-catalog.cjs'));
const cellsN=Number(process.env.LUCKY_LOCAL_CELLS),basePort=Number(process.env.LUCKY_LOCAL_FIRST_PORT);
assert.ok(cellsN===1&&basePort>=55000&&basePort+cellsN<56000);
assert.ok(!Object.keys(process.env).some(x=>x.startsWith('RAILWAY_')));
const diagnostics={},offerReadbacks=[],probeTimeouts=[],stageErrors=[],wsActionErrors=[],holdSamples=[];
const closeEvidence=[],childExits=[];
const pgHolds=[],pgHoldTasks=[],pgSampledSides=new Set();
function samplePgHold(op,side){
 if(pgSampledSides.has(side)||pgSampledSides.size>=5)return;
 pgSampledSides.add(side);
 const started=performance.now();
 pgHoldTasks.push(op.query({text:`SELECT state,wait_event_type,wait_event,
 integer '1' * floor(extract(epoch FROM clock_timestamp()-query_start)*1000)::int AS query_age_ms,
 integer '1' * floor(extract(epoch FROM clock_timestamp()-xact_start)*1000)::int AS tx_age_ms
 FROM pg_stat_activity WHERE usename=$1 AND application_name=$2
 ORDER BY backend_start LIMIT 2`,values:[role,'lucky-sg100-local-'+side],query_timeout:450})
 .then(x=>pgHolds.push({side,lagMs:Math.round(performance.now()-started),rows:x.rows}),()=>{}));
}
const {now:traceNow,makeMeter}=require(path.resolve(process.env.LUCKY_LOCAL_TRACE_TOOLS,'trace-meter.cjs')),meter=makeMeter();
const clients=[],children=[],dbs=[],errors=[],cells=[],rollLatency=[],joinLatency=[],peaks={rss:0};
let closing=false;const checkout={},rewards=[],wide={bytes:0,frames:0,proofFrames:0,proofBytes:0,stateBytes:0,initialBytes:0,resumeBytes:0,rollBytes:0,timeoutBytes:0,otherStateBytes:0};
const h=monitorEventLoopDelay({resolution:20});h.enable();
const wall=()=>Math.round(performance.now());
const qtile=(values,p)=>values.toSorted((a,b)=>a-b)[Math.ceil(values.length*p)-1];
const lat=values=>({n:values.length,p50:qtile(values,.5),p95:qtile(values,.95),p99:qtile(values,.99),max:qtile(values,1)});
async function until(fn,ms,message){
 const end=performance.now()+ms;
 while(performance.now()<end){
  if(errors.length)throw Error(errors[0]);
  const v=await fn();if(v)return v;
  await sleep(5);
 }
 throw Error(message);
}
async function timeout(p,ms,message){
 const ac=new AbortController();
 try{return await Promise.race([p,sleep(ms,null,{signal:ac.signal}).then(()=>{throw Error(message);})]);}
 finally{ac.abort();}
}
async function makeCell(i){
 const u=new URL('postgresql://lucky_catalog_operator@127.0.0.1:'+String(basePort+i)+'/lucky_catalog_qa');
 u.password=process.env.LUCKY_LOCAL_OPERATOR_PW;
 const op=new Client({connectionString:u.href,connectionTimeoutMillis:2500});await op.connect();dbs.push(op);
 const ver=(await op.query('SHOW server_version_num')).rows[0].server_version_num;
 assert.ok(Number(ver)>=170000&&Number(ver)<180000);
 const roster=Array.from({length:10000},()=>randomUUID()),ref='tpwmcozkzlvolehozzri';
 const sqlConfig={run,ref,db:'lucky_catalog_qa',uids:roster};
 await op.query(render(sqlConfig,'prepare').sql);
 const marker=(await op.query('SELECT intake_stop,expiry FROM lg_p5p_scope.marker')).rows[0];
 const pass=randomBytes(20).toString('hex');
 await op.query(`ALTER ROLE ${role} LOGIN PASSWORD '${pass}' VALID UNTIL '${marker.expiry.toISOString()}'`);
 const write=new URL(u.href);write.username=role;write.password=pass;
 const scope={run,ref,runtimeBase,roster,intake:+marker.intake_stop,expiry:+marker.expiry,timer:1200,
  armedAt:Date.now()-1000,project:'5d695e45-30fe-4b08-b0d0-0b0d250937eb',releaseSha:'a'.repeat(40),region:'asia-southeast1-eqsg3a',
  environmentName:'qa-sgsoak-'+run.slice(0,8),environment:randomUUID(),services:{a:randomUUID(),b:randomUUID(),runner:randomUUID()},
  maxRooms:2500,maxConnections:10000,maxTurns:1200,urls:['ws://127.0.0.1:1111/ws','ws://127.0.0.1:1112/ws']};
 const scopeFile=path.join(scopeDir,'scope.json');fs.writeFileSync(scopeFile,JSON.stringify(scope),{mode:0o600});
 async function listener(side){
  const c=fork(path.join(__dirname,'preload.cjs'),[],{
   env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,PORT:'0',LUCKY_REHEARSAL_RUNTIME:root,
    LUCKY_LOCAL_PEER_PUSH:peerOn?'1':'0',LUCKY_LOCAL_PEER_ROUTE:'1',LUCKY_LOCAL_WRITER:write.href,LUCKY_LOCAL_SCOPE_FILE:scopeFile,LUCKY_LOCAL_SIDE:side,LUCKY_LOCAL_KEY:key},
   stdio:['ignore','ignore','pipe','ipc']});
  let logs='';c.on('message',m=>{if(m.checkouts&&!m.sampleId)checkout[side]=m; if(m.op==='qaTurnTrace')meter.mark(m.room,m.rev,m.stage,m.t,m.seat);});c.stderr.on('data',bytes=>{
   logs=(logs+bytes).slice(-5000);
   for(const line of bytes.toString().split('\n')){
    if(line.startsWith('QA hold sample ')&&holdSamples.length<20){try{holdSamples.push({side,...JSON.parse(line.slice(15))});samplePgHold(op,side);}catch{}}
    if(line.startsWith('QA WS action ')&&wsActionErrors.length<25){try{wsActionErrors.push(JSON.parse(line.slice(13)));}catch{}}
    if(line.startsWith('QA turn stage ')&&stageErrors.length<25){try{stageErrors.push(JSON.parse(line.slice(14)));}catch{}}
    if(line.startsWith('QA offer readback ')&&offerReadbacks.length<15){try{offerReadbacks.push(JSON.parse(line.slice(18)));}catch{}}
    let m=line.match(/(?:Room halted: [a-f0-9-]+ |Turn commit failed |Relay poll deferred )([A-Z0-9_]+(?:: [A-Z0-9_]+)?)/);
    if(m&&Object.keys(diagnostics).length<=30)diagnostics[m[1]]=(diagnostics[m[1]]??0)+1;
   }
  });
  const done=once(c,'exit');children.push({c,done,side});
  c.on('exit',(code,signal)=>{if(!closing&&childExits.length<8)childExits.push({side,code,signal});});
  const [{port,owner}]=await timeout(Promise.race([once(c,'message'),done.then(()=>{throw Error('Listener exited before readiness: '+logs);})]),13000,'Listener boot timeout');
  bus.register(c,owner);
  assert.ok(Number.isInteger(port)&&port>0&&port<65536);
  const base='127.0.0.1:'+port;
  assert.equal((await fetch('http://'+base+'/health',{signal:AbortSignal.timeout(3000)})).status,200);
  return 'ws://'+base+'/ws';
 }
 const key=randomBytes(32).toString('hex'),urls=await Promise.all(['a','b'].map(listener));
 const m=manifest({...scope,urls:urls.slice(0,2)},{loopback:true}),auth=tickets(m,key);
 return {op,auth,urls,roster,sqlConfig,peers:[],rooms:[]};
}
async function join(cell,i,enter=true){
 const side='ab'[i%2],uid=cell.roster[i],url=cell.urls[i%2],socket=new WebSocket(url,
  {headers:{'x-lucky-qa-admission':cell.auth.header(side)},followRedirects:false,handshakeTimeout:4000,maxPayload:131072});
 const p={socket,side,uid,name:'QA '+i,head:null,joinAt:null,proofUntil:0,rematchFrom:null};clients.push(p);cell.peers.push(p);
 socket.on('error',()=>{if(!closing)errors.push('socket error');});
 socket.on('close',(code,raw)=>{
  if(closing)return;
  const reason=raw.toString();
  const safe=['room feed unavailable','queue session replaced or expired','duplicate session','QA window closed','Server capacity gate'].includes(reason)?reason:reason?'other':'none';
  if(closeEvidence.length<20)closeEvidence.push({side,code,reason:safe,hadRoom:!!p.head,open:openSockets()});
  errors.push('unexpected socket close');
 });
 socket.on('message',raw=>{
  try{
   const frame=JSON.parse(raw.toString());
   wide.frames++;wide.bytes+=raw.length;
   if(frame.type==='roll_ready'){
    wide.proofFrames++;wide.proofBytes+=raw.length;
    if(p.head?.roomId===frame.roomId&&p.head.revision===frame.revision)p.proofUntil=wall()+frame.rollReadyMs;return;
   }
   if(frame.type==='error')throw Error(frame.message);
   if(frame.type!=='state')return;
   wide.stateBytes+=raw.length;
   const category=({start:'initialBytes',resume:'resumeBytes',roll:'rollBytes',timeout:'timeoutBytes'})[frame.event?.type]??'otherStateBytes';
   wide[category]+=raw.length;
   if(!p.head&&!p.rematchFrom)joinLatency.push(wall()-p.joinAt);
   if(p.rematchFrom&&frame.roomId===p.rematchFrom)return;
   if(p.head&&(p.head.roomId!==frame.roomId||frame.revision<=p.head.revision))throw Error('room or revision divergence');
   if(frame.event?.type==='roll')meter.mark(frame.roomId,frame.revision,'client',traceNow(),frame.seat);
   p.head={...frame,at:wall()};p.proofUntil=wall()+(frame.rollReadyMs??0);p.turnWatcher?.();
  }catch(e){if(!closing)errors.push(String(e.message));p.turnWatcher?.(e);}
 });
 await timeout(once(socket,'open'),4500,'WebSocket not open');
 p.joinAt=wall();
 if(enter) enterQueue(cell,p);return p;
}
function enterQueue(cell,p){
 p.joinAt=wall();
 p.socket.send(JSON.stringify({type:'join',mode:'free',name:p.name,accessToken:cell.auth.issue(p.uid,p.side)}));
}
async function fill(cell,from,to){
 for(const p of cell.peers)if(!p.head)enterQueue(cell,p);
 for(let i=from;i<to;i+=20){
  await until(()=>cell.peers.filter(p=>!p.head).length<=100,10000,'Backpressure: over 100 pending joins');
  await Promise.all(Array.from({length:Math.min(20,to-i)},(_,j)=>join(cell,i+j)));
  await sleep(42);
 }
 await until(()=>cell.peers.length===to&&cell.peers.every(p=>p.head),12500,to+' seats not ready; first state '+cell.peers.filter(p=>p.head).length);
 const groups=new Map();
 for(const p of cell.peers){
  const s=p.head,room=groups.get(s.roomId)??Array(4).fill(null);
  assert.equal(room[s.seat],null);room[s.seat]=p;groups.set(s.roomId,room);
 }
 cell.rooms=[...groups.values()];
 assert.equal(cell.rooms.length,to/4);
 assert.ok(cell.rooms.every(p=>p.every(Boolean)));
}
function syncRoom(group){
 const h=group[0].head;
 if(!h||!group.every(p=>p.head?.roomId===h.roomId&&p.head.revision===h.revision))return null;
 return h;
}
async function issueRoll(group,initial){
 const actor=group[initial.game.current],at=wall(),sentAt=Date.now();
 await new Promise((resolve,reject)=>{
  const finish=(err)=>{
   clearTimeout(timer);
   for(const p of group)if(p.turnWatcher===check)p.turnWatcher=null;
   if(err)reject(err);else resolve();
  };
  const check=err=>{
   if(err)return finish(err);
   if(group.every(p=>p.head?.revision>initial.revision))finish();
  };
  const timer=setTimeout(()=>{
   const state=group.map(p=>({side:p.side,seat:p.head?.seat,
     observed:p.head?.revision??null,expectedRevision:initial.revision+1,sameRoom:p.head?.roomId===initial.roomId}));
   if(probeTimeouts.length<8)probeTimeouts.push({roomId:initial.roomId,revision:initial.revision+1,sentAt,timedOutAt:Date.now()});
   finish(Error('roll delivery timeout '+JSON.stringify({elapsedMs:wall()-at,clockRemainingMs:initial.deadline-Date.now(),state})));
  },2800);
  for(const p of group)p.turnWatcher=check;
  meter.mark(initial.roomId,initial.revision+1,'sent');
  try{actor.socket.send('{"type":"roll"}');}catch(error){finish(error);}
 });
 const first=group[0].head;
 if(!group.every(p=>p.head.roomId===first.roomId&&p.head.revision===initial.revision+1&&p.head.event.type==='roll'&&
  p.head.event.actor===initial.game.current&&p.head.deadline===first.deadline&&isDeepStrictEqual(p.head.game,first.game)))throw Error('roll frames diverged '+JSON.stringify({
   submittedRevision:initial.revision,actor:initial.game.current,initialClockRemainingMs:initial.deadline-Date.now(),
   frames:group.map(({head:f})=>({sameRoom:f.roomId===first.roomId,revision:f.revision,type:f.event.type,actor:f.event.actor,
    sameDeadline:f.deadline===first.deadline,sameGame:isDeepStrictEqual(f.game,first.game)}))}));
 rollLatency.push(Math.max(...group.map(p=>p.head.at))-at);
 if(first.game.over)rewards.push(first.roomId);
 return first;
}
let rematchChain=Promise.resolve(),rematches=0;
async function rematch(cell,group,prior){
 // At most one four-seat rematch in the shared queue at a time.
 const job=rematchChain.then(async()=>{
  await sleep(180);
  for(const p of group){
   p.head=null;p.rematchFrom=prior;
   p.socket.send(JSON.stringify({type:'join',mode:'free',name:p.name,accessToken:cell.auth.issue(p.uid,p.side)}));
  }
  await until(()=>group.every(p=>p.head),5500,'rematch did not bring back four seats');
  assert.ok(group.every(p=>p.head.event.type==='start'&&p.head.roomId!==prior&&p.head.revision===0));
  const sorted=group.toSorted((a,b)=>a.head.seat-b.head.seat);
  assert.deepEqual(sorted.map(p=>p.head.seat),[0,1,2,3]);
  assert.ok(syncRoom(sorted));
  for(const p of sorted)p.rematchFrom=null;
  group.splice(0,4,...sorted);rematches++;
 });
 rematchChain=job.catch(()=>{});
 return job;
}
async function samplePools(id){
 return Object.fromEntries(await Promise.all(children.map(x=>new Promise((resolve,reject)=>{
  const end=setTimeout(()=>{x.c.off('message',receive);reject(Error('pool sample timed out'));},2200);
  function receive(m){if(m.sampleId!==id)return;clearTimeout(end);x.c.off('message',receive);resolve([x.side,m]);}
  x.c.on('message',receive);x.c.send({op:'poolMetrics',id});
 }))));
}
async function dbSample(db){
 const sql=`SELECT pg_database_size(current_database())::text db_size,
 pg_current_wal_insert_lsn()::text lsn,
 (SELECT count(*)::int FROM pg_stat_activity WHERE usename=$1 AND backend_type='client backend') writers,
 (SELECT count(*)::int FROM pg_stat_activity WHERE usename=$1 AND wait_event_type='Lock') lock_wait,
 (SELECT count(*)::int FROM pg_stat_activity WHERE usename=$1 AND wait_event_type='IO') io_wait,
 (SELECT count(*)::int FROM pg_stat_activity WHERE usename=$1 AND state='active' AND wait_event_type IS NULL) active_no_wait,
 (SELECT coalesce(sum(pg_total_relation_size(c.oid)),0)::text FROM pg_class c
  JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','m') AND n.nspname LIKE 'lg_p5p_%') scoped_size,
 (SELECT count(*)::int FROM lg_p5p_game.turn_receipts) receipts,
 (SELECT count(*)::int FROM lg_p5p_relay.owner_pulse) pulses`;
 return (await db.query(sql,[role])).rows[0];
}
function openSockets(){return clients.filter(p=>p.socket.readyState===WebSocket.OPEN).length;}
async function runTest(){
 const started=wall(),cell=await makeCell(0);cells.push(cell);
 const t=[],duration=Number(process.env.LUCKY_IDLE_MS||30000),active=Number(process.env.LUCKY_ACTIVE_MS||145000);
 assert.ok(duration>=5000&&duration<=120000&&active>=20000&&active<=300000);
 const db=cell.op,dbCounts=async()=> (await db.query(`SELECT
 (SELECT count(*)::int FROM lg_p5p_game.rooms) rooms,
 (SELECT count(*)::int FROM lg_p5p_game.turn_receipts WHERE event_type='roll') rolls,
 (SELECT count(*)::int FROM lg_p5p_game.turn_receipts WHERE event_type='timeout') timeouts,
 (SELECT coalesce(sum(revision),0)::int FROM lg_p5p_game.rooms) revisions,
 (SELECT used FROM lg_p5p_scope.receipt_budget) receipts,
 (SELECT count(*)::int FROM lg_p5p_game.score_events) awards
 `)).rows[0];
 async function snapshot(label){
  const began=performance.now();
  const [pool,counts]=await Promise.all([samplePools(label),dbCounts()]);
  return {now:(began+performance.now())/2,pool,counts,ws:{...wide},peer:bus.sample()};
 }
 async function phase(name,wait,players,playing){
  assert.equal(openSockets(),players);
  const a=await snapshot(name+'-start'),end=performance.now()+wait;
  const at=rollLatency.length,rematchAt=rematches;
  let forcedTimeouts=0, next=performance.now()+1000;
  const skip=new Set();
  while(performance.now()<end){
   if(errors.length)throw Error(errors[0]);
   if(!playing){await sleep(Math.min(250,end-performance.now()));continue;}
   const index=Math.max(0,Math.round((next-a.now-1000)/5000));
   for(const [i,g] of cell.rooms.entries()){
    if(performance.now()>end-550)break;
    const snap=syncRoom(g);
    if(index===4&&!skip.has(i)&&snap){skip.add(i);continue;}
    if(skip.has(i)){
     if(snap?.event?.type!=='timeout')continue;
     assert.ok(g.every(p=>p.head.event.type==='timeout'&&p.head.deadline===snap.deadline&&isDeepStrictEqual(p.head.game,snap.game)));
     skip.delete(i);forcedTimeouts++;
    }
    if(!snap||snap.game.over||snap.deadline-Date.now()<1600||g[snap.game.current].proofUntil<=wall())continue;
    const received=await issueRoll(g,snap);
    if(received.game.over)await rematch(cell,g,received.roomId);
   }
   next+=5000;
   await sleep(Math.max(0,Math.min(next,end)-performance.now()));
  }
  const b=await snapshot(name+'-end'),elapsed=(b.now-a.now)/1000;
  assert.equal(openSockets(),players);
  const sides=Object.keys(a.pool);
  const sum=(read)=>sides.reduce((n,side)=>n+read(b.pool[side],a.pool[side]),0);
  const pgDown=sum((q,p)=>q.pgReceived-p.pgReceived),pgUp=sum((q,p)=>q.pgSent-p.pgSent);
  const queryCounts={};
  for(const side of sides)for(const [key,val] of Object.entries(b.pool[side].queryCounts))
    queryCounts[key]=(queryCounts[key]??0)+val-(a.pool[side].queryCounts[key]??0);
  const receipts=Object.fromEntries(Object.keys(a.counts).map(k=>[k,b.counts[k]-a.counts[k]]));
  assert.equal(receipts.receipts,receipts.rolls+receipts.timeouts);
  assert.equal(receipts.receipts,receipts.revisions);
  assert.equal(receipts.rolls,rollLatency.length-at);
  assert.equal(pgDown>=0&&pgUp>=0,true);
  assert.equal(sum((q,p)=>q.checkoutErrors-p.checkoutErrors),0);
  assert.deepEqual(errors,[]);
  if(playing&&wait>=50000)assert.equal(forcedTimeouts,players/4);
  if(!playing)assert.equal(receipts.receipts,0);
  const result={name,elapsed,players,rooms:playing?players/4:0,pgDown,pgUp,pgDownBps:pgDown/elapsed,pgUpBps:pgUp/elapsed,
   wsApplicationBytes:b.ws.bytes-a.ws.bytes,wsApplicationFrames:b.ws.frames-a.ws.frames,peerBytes:b.peer.bytes-a.peer.bytes,
   queryCounts,receipts,forcedTimeouts,rematches:rematches-rematchAt,rollToAllFourMs:lat(rollLatency.slice(at)),rssBytes:sum(q=>q.rss),
   serverCores:sum((q,p)=>q.cpu.user+q.cpu.system-p.cpu.user-p.cpu.system)/elapsed/1e6};
  t.push(result);console.log(JSON.stringify({event:'phase',...result}));
 }
 console.log(JSON.stringify({event:'prepared',setupMs:wall()-started,peerOn}));
 await phase('idle_no_sockets',duration,0,false);
 await Promise.all(Array.from({length:4},(_,i)=>join(cell,i,false)));
 await phase('open_socket_no_join',duration,4,false);
 let before=await snapshot('join-4-begin');
 await fill(cell,4,4);
 let joined=await snapshot('join-4-end');
 console.log(JSON.stringify({event:'join',newSeats:4,joinToFirstStateMs:lat(joinLatency.slice(0,4)),
   pgDown:Object.keys(joined.pool).reduce((n,k)=>n+joined.pool[k].pgReceived-before.pool[k].pgReceived,0)}));
 await phase('one_free4_room',active,4,true);
 before=await snapshot('join-8-begin');
 await fill(cell,4,8);
 joined=await snapshot('join-8-end');
 console.log(JSON.stringify({event:'join',newSeats:4,joinToFirstStateMs:lat(joinLatency.slice(4,8)),
   pgDown:Object.keys(joined.pool).reduce((n,k)=>n+joined.pool[k].pgReceived-before.pool[k].pgReceived,0)}));
 await phase('two_free4_rooms',active,8,true);
 const {rows:[awards]}=await db.query(`WITH expected AS (
  SELECT t.room_id, a->>'eventId' event_id, (a->>'uid')::uuid uid,
    a->>'mode' mode,a->>'kind' kind,(a->>'points')::int points
  FROM lg_p5p_game.turn_receipts t CROSS JOIN LATERAL jsonb_array_elements(t.award_events) a
 ), actual AS (
  SELECT game_id,event_id,uid,mode,kind,points FROM lg_p5p_game.score_events
 ), missing AS (SELECT * FROM expected EXCEPT ALL SELECT * FROM actual),
 extra AS (SELECT * FROM actual EXCEPT ALL SELECT * FROM expected)
 SELECT (SELECT count(*)::int FROM expected) expected,
  (SELECT count(*)::int FROM actual) actual,
  (SELECT count(*)::int FROM missing) missing,
  (SELECT count(*)::int FROM extra) extra`);
 assert.equal(awards.missing,0);assert.equal(awards.extra,0);
 const durable=await dbCounts();
 assert.equal(durable.rolls,rollLatency.length);assert.equal(durable.receipts,durable.revisions);assert.equal(durable.receipts,durable.rolls+durable.timeouts);
 closing=true;
 for(const {c} of children)c.kill('SIGTERM');
 for(const {done} of children)assert.deepEqual(await timeout(done,5500,'listener drain timeout'),[0,null]);
 await db.query(render(cell.sqlConfig,'retire').sql);await db.query(render(cell.sqlConfig,'drop').sql);
 const leftover=(await db.query(`SELECT (SELECT count(*)::int FROM pg_namespace WHERE nspname LIKE 'lg_p5p_%') schemas,
   (SELECT count(*)::int FROM pg_roles WHERE rolname LIKE 'lg_p5p_%') roles,
   (SELECT count(*)::int FROM pg_stat_activity WHERE usename LIKE 'lg_p5p_%') sessions,
   (SELECT count(*)::int FROM game.rooms WHERE status='untouched-sentinel') sentinel`)).rows[0];
 assert.deepEqual(leftover,{schemas:0,roles:0,sessions:0,sentinel:1});
 console.log(JSON.stringify({event:'verified',awards,durable,leftover,phaseCount:t.length}));
}
runTest().catch(async e=>{await Promise.allSettled(pgHoldTasks);console.log(JSON.stringify({event:'failure',closeEvidence,childExits,pgHolds,holdSamples,wsActionErrors,stageErrors,diagnostics,offerReadbacks,first:String(e.message).slice(0,1200)}));console.error(e);process.exitCode=1;}).finally(async()=>{
 closing=true;h.disable();for(const p of clients)p.socket.terminate();
 for(const x of children)if(x.c.exitCode===null&&x.c.signalCode===null)x.c.kill('SIGKILL');
 await Promise.allSettled(children.map(x=>x.done));
 await Promise.allSettled(dbs.map(x=>x.end()));
 fs.rmSync(scopeDir,{recursive:true,force:true});
});
