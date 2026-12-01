'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),{randomBytes,randomUUID}=require('node:crypto');
const {fork}=require('node:child_process'),{once}=require('node:events'),{setTimeout:sleep}=require('node:timers/promises');
const {performance,monitorEventLoopDelay}=require('node:perf_hooks');
const {isDeepStrictEqual}=require('node:util');
const {WebSocket}=require('ws'),{Client}=require('pg');
const peerOn=process.env.LUCKY_LOCAL_PEER_PUSH==='1';
const bus=require('../ipc-bus.cjs').createBus({enabled:peerOn,dropEvery:Number(process.env.LUCKY_LOCAL_PEER_DROP||0)});
const root=path.resolve(process.env.LUCKY_LOCAL_RUNTIME),catalogDir=path.resolve(process.env.LUCKY_LOCAL_CATALOG);
const {run,role,runtimeBase}=require(path.join(root,'compiled-run.json'));
const {manifest,tickets}=require(path.join(root,'private-qa-contract.cjs'));
const {render}=require(path.join(catalogDir,'render-catalog.cjs'));
const cellsN=Number(process.env.LUCKY_LOCAL_CELLS),basePort=Number(process.env.LUCKY_LOCAL_FIRST_PORT);
assert.ok(cellsN===1&&basePort>=55000&&basePort+cellsN<56000);
assert.ok(!Object.keys(process.env).some(x=>x.startsWith('RAILWAY_')));
const clients=[],children=[],dbs=[],errors=[],cells=[],rollLatency=[],joinLatency=[],peaks={rss:0};
let closing=false;const checkout={},logsBySide={};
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
 const roster=Array.from({length:1000},()=>randomUUID()),ref='tpwmcozkzlvolehozzri';
 const sqlConfig={run,ref,db:'lucky_catalog_qa',uids:roster};
 await op.query(render(sqlConfig,'prepare').sql);
 const marker=(await op.query('SELECT intake_stop,expiry FROM lg_p5p_scope.marker')).rows[0];
 const pass=randomBytes(20).toString('hex');
 await op.query(`ALTER ROLE ${role} LOGIN PASSWORD '${pass}' VALID UNTIL '${marker.expiry.toISOString()}'`);
 const write=new URL(u.href);write.username=role;write.password=pass;
 const scope={run,ref,runtimeBase,roster,intake:+marker.intake_stop,expiry:+marker.expiry,timer:1200,
  armedAt:Date.now()-1000,project:'5d695e45-30fe-4b08-b0d0-0b0d250937eb',releaseSha:'a'.repeat(40),region:'asia-southeast1-eqsg3a',
  environmentName:'qa-sgsoak-'+run.slice(0,8),environment:randomUUID(),services:{a:randomUUID(),b:randomUUID(),runner:randomUUID()},
  maxRooms:250,maxConnections:1000,maxTurns:1200,urls:['ws://127.0.0.1:1111/ws','ws://127.0.0.1:1112/ws']};
 async function listener(side){
  const c=fork(path.join(__dirname,'preload.cjs'),[],{
   env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,PORT:'0',LUCKY_REHEARSAL_RUNTIME:root,
    LUCKY_LOCAL_PEER_PUSH:peerOn?'1':'0',LUCKY_LOCAL_WRITER:write.href,LUCKY_LOCAL_SCOPE:JSON.stringify(scope),LUCKY_LOCAL_SIDE:side,LUCKY_LOCAL_KEY:key},
   stdio:['ignore','ignore','pipe','ipc']});
  let logs='';logsBySide[side]=()=>logs;c.on('message',m=>{if(m.checkouts)checkout[side]=m;});c.stderr.on('data',bytes=>{logs=(logs+bytes).slice(-3000);});
  const done=once(c,'exit');children.push({c,done,side});
  const [{port,owner}]=await timeout(Promise.race([once(c,'message'),done.then(()=>{throw Error('Listener exited before readiness: '+logs);})]),13000,'Listener boot timeout');
  bus.register(c,owner);
  assert.ok(Number.isInteger(port)&&port>0&&port<65536);
  const base='127.0.0.1:'+port;
  assert.equal((await fetch('http://'+base+'/health',{signal:AbortSignal.timeout(3000)})).status,200);
  assert.match(owner,/^[a-f0-9-]{36}$/);
  return {url:'ws://'+base+'/ws',owner};
 }
 const key=randomBytes(32).toString('hex'),listeners=await Promise.all(['a','b','c','d','e'].map(listener)),urls=listeners.map(x=>x.url);
 const m=manifest({...scope,urls:urls.slice(0,2)},{loopback:true}),auth=tickets(m,key);
 return {op,auth,urls,writerDsn:write.href,victimOwner:listeners[0].owner,roster,sqlConfig,peers:[],rooms:[]};
}
async function join(cell,i){
 const route=(i%100)%5===4&&i%100<5?'a':(i%100)%5===4&&i%100<10?'b':(i%100)%5===3&&i%100<5?'a':'abcde'[i%5],side=route,uid=cell.roster[i],url=cell.urls['abcde'.indexOf(side)],socket=new WebSocket(url,
  {headers:{'x-lucky-qa-admission':cell.auth.header(side)},followRedirects:false,handshakeTimeout:4000,maxPayload:131072});
 const p={socket,side,uid,head:null,joinAt:null,planned:false};clients.push(p);cell.peers.push(p);
 socket.on('error',()=>{if(!closing&&!p.planned)errors.push('socket error');});
 socket.on('close',()=>{if(!closing&&!p.planned)errors.push('unexpected socket close');});
 socket.on('message',raw=>{
  try{
   const frame=JSON.parse(raw.toString());
   if(frame.type==='error')throw Error(frame.message);
   if(applyProof(p,frame)||frame.type!=='state')return;
   if(!p.head)joinLatency.push(wall()-p.joinAt);
   if(p.head&&(p.head.roomId!==frame.roomId||frame.revision<=p.head.revision))throw Error('room or revision divergence');
   p.head={...frame,at:wall()};
  }catch(e){if(!closing&&!p.planned)errors.push(String(e.message));}
 });
 await timeout(once(socket,'open'),4500,'WebSocket not open');
 p.joinAt=wall();
 socket.send(JSON.stringify({type:'join',mode:'free',name:'QA '+i,accessToken:cell.auth.issue(uid,side)}));
}
async function fill(cell,from,to){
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
async function oneRoll(group){
 const start=await until(()=>{
  const x=group[0].head;
  return !x.game.over&&x.deadline-Date.now()>2200&&group[x.game.current].proofUntil>wall()&&group.every(p=>p.head.revision===x.revision)?x:null;
 },4500,'Waiting for stable previous turn');

 const actor=group[start.game.current],at=wall();
 actor.socket.send('{"type":"roll"}');
 await until(()=>group.every(p=>p.head.revision>start.revision),2800,'roll not delivered to four seats');
 const first=group[0].head;
 assert.ok(group.every(p=>p.head.revision===start.revision+1&&p.head.event.type==='roll'&&
  p.head.event.actor===start.game.current&&p.head.deadline===first.deadline&&
  isDeepStrictEqual(p.head.game,first.game)));
 rollLatency.push(Math.max(...group.map(p=>p.head.at))-at);
}
function applyProof(p,f){
 if(f.type==='roll_ready'){
  if(p.head?.roomId===f.roomId&&p.head.revision===f.revision)p.proofUntil=wall()+f.rollReadyMs;
  return true;
 }
 if(f.type==='state'){
  assert.ok(Number.isInteger(f.rollReadyMs)&&f.rollReadyMs>=0&&f.rollReadyMs<=20000);
  p.proofUntil=wall()+f.rollReadyMs;
 }
 return false;
}
function openSockets(){return clients.filter(p=>p.socket.readyState===WebSocket.OPEN).length;}
async function runTest(){
 const prep=wall();for(let i=0;i<cellsN;i+=2){
  cells.push(...await Promise.all(Array.from({length:Math.min(2,cellsN-i)},(_,j)=>makeCell(i+j))));
 }
 console.log(JSON.stringify({event:'prepared',cells:cellsN,listeners:children.length,ms:wall()-prep}));
 const stages=[100,300,600,1000].filter(n=>n<=Number(process.env.LUCKY_LOCAL_RAMP_MAX||1000));
 let prior=0;const phases=[];
 for(const n of stages){
  const began=wall(),counts=joinLatency.length;
  await fill(cells[0],prior,n);prior=n;
  assert.equal(openSockets(),n);
  const phase={event:'ramp',cells:1,sockets:openSockets(),rooms:n/4,readyMs:wall()-began,joinToFirstStateMs:lat(joinLatency.slice(counts))};
  phases.push(phase);console.log(JSON.stringify(phase));
 }

 const scale=prior/100;
 const cell=cells[0];
 const check=new (require('pg').Pool)({connectionString:cell.writerDsn,max:1,connectionTimeoutMillis:1500});
 const {makeRoomFeedReader}=require(path.join(root,'backend/railway/remote-room-feed.cjs'));
 try{
  const group=cell.rooms[0],seat=group[0],room=seat.head.roomId;
  const outsider=cell.peers.find(p=>p.head.roomId!==room);
  const read=makeRoomFeedReader(check,{recover:true});
  const result=await read.batch([{uid:outsider.uid,roomId:room},{uid:seat.uid,roomId:room}]);
  assert.equal(result.length,1);assert.equal(result[0].subscriber_uid,seat.uid);assert.equal(result[0].room_id,room);
  assert.equal(result[0].seat,0);assert.ok(result[0].game_state);
  const [stable]=await read.batch([{uid:seat.uid,roomId:room,deliveredRevision:result[0].revision}]);
  assert.equal(stable.subscriber_uid,seat.uid);assert.equal(stable.game_state,null);assert.equal(stable.deadline_ms,null);
  const rows=await read.batch([{uid:outsider.uid,roomId:room},{uid:group[0].uid,roomId:room},
    {uid:group[1].uid,roomId:room},{uid:group[2].uid,roomId:room,deliveredRevision:stable.revision}]);
  assert.equal(rows.length,3);
  const bySeat=Object.fromEntries(rows.map(x=>[x.seat,x]));
  assert.strictEqual(bySeat[0].game_state,bySeat[1].game_state);
  assert.equal(bySeat[2].game_state,null);
  assert.equal(bySeat[1].subscriber_uid,group[1].uid);

  console.log(JSON.stringify({event:'membership',outsideRoomOmitted:true,seatMappedFromSecondSlot:true,unchangedHasNoFullState:true,sameRoomStateSharedInRam:true}));
 }finally{await check.end();}
 const writerStats=async()=>(
  await cell.op.query("SELECT count(*)::int n FROM pg_stat_activity WHERE usename=$1 AND backend_type='client backend'",[role])
 ).rows[0].n;
 const routes={a:0,b:0,c:0,d:0,e:0};
 for(const p of clients)routes[p.side]++;
 assert.deepEqual(routes,{a:22*scale,b:21*scale,c:20*scale,d:19*scale,e:18*scale});
 const pre=await cell.op.query("SELECT room_id,lease_owner,lease_epoch,revision FROM lg_p5p_game.rooms");
 const before=new Map(pre.rows.map(row=>[row.room_id,row]));
 const victimRows=new Map(pre.rows.filter(x=>x.lease_owner===cell.victimOwner).map(r=>[r.room_id,r]));
 assert.ok(victimRows.size>0);
 const lost=clients.filter(p=>p.side==='a');
 const dest='b'.repeat(4*scale)+'c'.repeat(5*scale)+'d'.repeat(6*scale)+'e'.repeat(7*scale);
 // Mix reconnections across all survivors rather than stacking one process at a time.
 const groups=Object.fromEntries([...new Set(dest)].map(k=>[k,[...dest].filter(x=>x===k).length]));
 const targets=[];while(targets.length<dest.length)for(const k of 'bcde')if(groups[k]>0){targets.push(k);groups[k]--;}
 const durations=[],fails=[],lostResumeStates=[],lostRooms=new Set(lost.map(p=>p.head.roomId));
 let peak=0,sampling=true;
 const monitor=(async()=>{while(sampling){peak=Math.max(peak,await writerStats());await sleep(100);}})();
 const killed=children.find(x=>x.side==='a');
 const end=new Map(lost.map(p=>[p,once(p.socket,'close')]));
 lost.forEach(p=>{p.planned=true;});
 const killAt=wall();killed.c.kill('SIGKILL');
 assert.deepEqual(await timeout(killed.done,2500,'process did not stop'),[null,'SIGKILL']);
 await timeout(Promise.all([...end.values()]),3500,'planned lost sockets did not close');
 assert.equal(openSockets(),78*scale);
 async function resume(p,side){
  const former=p.head;
  const socket=new WebSocket(cell.urls['abcde'.indexOf(side)],{
    headers:{'x-lucky-qa-admission':cell.auth.header(side)},followRedirects:false,handshakeTimeout:2500,maxPayload:131072});
  p.socket=socket;p.side=side;
  let result=null,done=false;
  function send(){
   if(socket.readyState===WebSocket.OPEN&&!done)socket.send(JSON.stringify({type:'join',mode:'free',resumeRoomId:former.roomId,
     accessToken:cell.auth.issue(p.uid,side,former.roomId)}));
  }
  socket.on('error',e=>{if(!done)result=e.code||'socket_error';else if(!closing)errors.push('reconnected socket error');});
  socket.on('close',()=>{if(!done)result=result||'socket_close';else if(!closing)errors.push('reconnected socket closed');});
  socket.on('message',raw=>{
   try{
    const f=JSON.parse(raw.toString());
    if(!done&&f.type==='resume_wait')return;
    if(!done&&f.type==='error'){result='server:'+String(f.message).slice(0,160);return;}
    if(applyProof(p,f)||f.type!=='state')return;
    if(f.roomId!==former.roomId||f.seat!==former.seat||
       f.revision<p.head.revision||(!done&&f.event.type!=='resume')){
     result='resume_frame_mismatch';return;
    }
    p.head={...f,at:wall()};
    if(!done){done=true;durations.push(wall()-killAt);if(victimRows.has(f.roomId))lostResumeStates.push(f.rollReadyMs);}
   }catch{result='decode_error';}
  });
  try{await timeout(once(socket,'open'),3000,'resume_upgrade_timeout');send();}
  catch(e){result=result||e.message;}
  // Approximate v12 wait loop, relative to process loss; remain inside 36s.
  while(!done&&!result&&wall()-killAt<36000){
   await sleep(350+Math.floor(Math.random()*150));
   if(!done&&!result&&wall()-killAt>=36000)break;
   if(!p.lastRetry||wall()-p.lastRetry>=2000){p.lastRetry=wall();send();}
  }
  if(!done){fails.push(result||'resume_budget_elapsed');socket.terminate();}
 }
 try{
  await Promise.all(lost.map(async(p,i)=>{await sleep(Math.floor(i/12)*140);await resume(p,targets[i]);}));
  const whyOwner=async()=>{
   const after=await cell.op.query("SELECT room_id,lease_owner,lease_epoch,revision,lease_until>clock_timestamp() AS live FROM lg_p5p_game.rooms WHERE room_id=ANY($1)",[[...victimRows.keys()]]);
   return after.rows;
  };
  const ownerChangesAtFirstResume=(await whyOwner()).filter(r=>r.lease_owner!==cell.victimOwner).length;
  const recoveredAt=new Map();
  let ownerDeadline=false;
  try{await until(async()=>{
   const after=await whyOwner();
   for(const r of after)if(r.lease_owner!==cell.victimOwner&&Number(r.lease_epoch)===Number(victimRows.get(r.room_id).lease_epoch)+1&&r.live&&!recoveredAt.has(r.room_id))recoveredAt.set(r.room_id,wall()-killAt);
   return recoveredAt.size===victimRows.size;
  },42000,'not all victim-owned rooms restored');}catch{ownerDeadline=true;}
  const changed=(await whyOwner()).filter(r=>r.lease_owner!==cell.victimOwner);
  const targetRecovered=new Set(lost.filter(p=>p.socket.readyState===WebSocket.OPEN).map(p=>p.head.roomId));
  const readyRooms=cell.rooms.filter(g=>g.every(p=>p.socket.readyState===WebSocket.OPEN));
  let postError=null;
  const groupId=g=>g[0].head.roomId;
  const recoveredGroups=readyRooms.filter(g=>recoveredAt.has(groupId(g)));
  const controlGroups=readyRooms.filter(g=>!victimRows.has(groupId(g))).slice(0,12);
  const rollArms=[...recoveredGroups,...controlGroups];
  let validRecoveredRolls=0,validControlRolls=0;
  const postErrors=[];
  await Promise.allSettled(rollArms.map(async(g,i)=>{
   await sleep(i*26);
   await oneRoll(g);
   if(recoveredAt.has(groupId(g)))validRecoveredRolls++;else validControlRolls++;
  })).then(values=>values.forEach(v=>{if(v.status==='rejected')postErrors.push(v.reason.message);}));
  postError=postErrors[0]??null;
  const totals=(await cell.op.query(`SELECT (SELECT count(*)::int FROM lg_p5p_game.rooms) rooms,
   (SELECT count(*)::int FROM lg_p5p_game.turn_receipts) receipts,
   (SELECT count(*)::int FROM lg_p5p_game.turn_receipts WHERE event_type='roll') rolls,
   (SELECT count(*)::int FROM lg_p5p_game.turn_receipts WHERE event_type='timeout') timeouts,
   (SELECT coalesce(sum(revision),0)::int FROM lg_p5p_game.rooms) revisions,
   (SELECT used FROM lg_p5p_scope.receipt_budget) budget`)).rows[0];
  assert.equal(totals.rooms,25*scale);assert.equal(totals.receipts,totals.rolls+totals.timeouts);
  assert.equal(totals.receipts,totals.revisions);assert.equal(totals.receipts,totals.budget);
  const finalRoutes={b:0,c:0,d:0,e:0};for(const p of clients)if(p.socket.readyState===WebSocket.OPEN)finalRoutes[p.side]++;
  const fault={event:'fault',peer:bus.sample(),routes,finalRoutes,beforeLoss:prior,afterLoss:78*scale,
   readyAfter:openSockets(),displaced:lost.length,roomsTouched:lostRooms.size,
   resumed:durations.length,failed:fails.length,failures:Object.fromEntries([...new Set(fails)].map(k=>[k,fails.filter(v=>v===k).length])),
   resumptionMs:lat(durations),roomsWithResumedSeat:targetRecovered.size,victimOwnedRooms:victimRows.size,leaseOwnerChanges:changed.length,ownerChangesAtFirstResume,ownerDeadline,ownerHandoffMs:lat([...recoveredAt.values()]),validRecoveredRolls,validControlRolls,
   receipts:totals,postRecoveryRolls:rollLatency.length,postRecoveryRollError:postError,otherSocketErrors:errors.length,writerPeak:peak};
  fault.victimResumeStatesNotReady=lostResumeStates.filter(x=>x===0).length;fault.victimResumeStates=lostResumeStates.length;
  console.log(JSON.stringify(fault));
  assert.ok(lostResumeStates.length>0&&lostResumeStates.every(x=>x===0));
  assert.equal(fails.length,0);assert.equal(recoveredAt.size,victimRows.size);
  assert.equal(validRecoveredRolls,victimRows.size);assert.equal(validControlRolls,12);
  assert.equal(errors.length,0);
  if(fails.length)console.log(JSON.stringify({event:'diagnostics',logs:Object.fromEntries(Object.entries(logsBySide).map(([k,v])=>[k,v()]))}));
  assert.equal(durations.length+fails.length,22*scale);
 }finally{sampling=false;await monitor;}
 closing=true;
 for(const {c,side} of children)if(side!=='a')c.kill('SIGTERM');
 for(const {done,side} of children)if(side!=='a')assert.deepEqual(await timeout(done,5700,'listener drain timeout'),[0,null]);
 console.log(JSON.stringify({event:'checkout',survivingListeners:checkout}));
 await Promise.all(cells.map(async c=>{
  await c.op.query(render(c.sqlConfig,'retire').sql);await c.op.query(render(c.sqlConfig,'drop').sql);
  const ans=(await c.op.query(`SELECT (SELECT count(*)::int FROM pg_namespace WHERE nspname LIKE 'lg_p5p_%') schemas,
   (SELECT count(*)::int FROM pg_roles WHERE rolname LIKE 'lg_p5p_%') roles,
   (SELECT count(*)::int FROM pg_stat_activity WHERE usename LIKE 'lg_p5p_%') sessions,
   (SELECT count(*)::int FROM game.rooms WHERE status='untouched-sentinel') sentinel`)).rows[0];
  assert.deepEqual(ans,{schemas:0,roles:0,sessions:0,sentinel:1});
 }));
 console.log(JSON.stringify({event:'cleanup',cellsCleaned:cellsN,listenersStopped:children.length,ordinarySentinelsKept:cellsN}));
}
runTest().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
 closing=true;h.disable();for(const p of clients)p.socket.terminate();
 for(const x of children)if(x.c.exitCode===null&&x.c.signalCode===null)x.c.kill('SIGKILL');
 await Promise.allSettled(children.map(x=>x.done));
 await Promise.allSettled(dbs.map(x=>x.end()));
});
