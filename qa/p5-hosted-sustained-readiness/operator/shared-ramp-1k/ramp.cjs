'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),{randomBytes,randomUUID}=require('node:crypto');
const {fork}=require('node:child_process'),{once}=require('node:events'),{setTimeout:sleep}=require('node:timers/promises');
const {performance,monitorEventLoopDelay}=require('node:perf_hooks');
const {isDeepStrictEqual}=require('node:util');
const {WebSocket}=require('ws'),{Client}=require('pg');
const root=path.resolve(process.env.LUCKY_LOCAL_RUNTIME),catalogDir=path.resolve(process.env.LUCKY_LOCAL_CATALOG);
const {run,role,runtimeBase}=require(path.join(root,'compiled-run.json'));
const {manifest,tickets}=require(path.join(root,'private-qa-contract.cjs'));
const {render}=require(path.join(catalogDir,'render-catalog.cjs'));
const cellsN=Number(process.env.LUCKY_LOCAL_CELLS),basePort=Number(process.env.LUCKY_LOCAL_FIRST_PORT);
assert.ok(cellsN===1&&basePort>=55000&&basePort+cellsN<56000);
assert.ok(!Object.keys(process.env).some(x=>x.startsWith('RAILWAY_')));
const clients=[],children=[],dbs=[],errors=[],cells=[],rollLatency=[],joinLatency=[],peaks={rss:0};
let closing=false;const checkout={};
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
    LUCKY_LOCAL_WRITER:write.href,LUCKY_LOCAL_SCOPE:JSON.stringify(scope),LUCKY_LOCAL_SIDE:side,LUCKY_LOCAL_KEY:key},
   stdio:['ignore','ignore','pipe','ipc']});
  let logs='';c.on('message',m=>{if(m.checkouts)checkout[side]=m;});c.stderr.on('data',bytes=>{logs=(logs+bytes).slice(-1000);});
  const done=once(c,'exit');children.push({c,done});
  const [{port}]=await timeout(Promise.race([once(c,'message'),done.then(()=>{throw Error('Listener exited before readiness: '+logs);})]),13000,'Listener boot timeout');
  assert.ok(Number.isInteger(port)&&port>0&&port<65536);
  const base='127.0.0.1:'+port;
  assert.equal((await fetch('http://'+base+'/health',{signal:AbortSignal.timeout(3000)})).status,200);
  return 'ws://'+base+'/ws';
 }
 const key=randomBytes(32).toString('hex'),urls=await Promise.all(['a','b','c','d','e'].map(listener));
 const m=manifest({...scope,urls:urls.slice(0,2)},{loopback:true}),auth=tickets(m,key);
 return {op,auth,urls,roster,sqlConfig,peers:[],rooms:[]};
}
async function join(cell,i){
 const side='abcde'[i%5],uid=cell.roster[i],url=cell.urls[i%5],socket=new WebSocket(url,
  {headers:{'x-lucky-qa-admission':cell.auth.header(side)},followRedirects:false,handshakeTimeout:4000,maxPayload:131072});
 const p={socket,head:null,joinAt:null};clients.push(p);cell.peers.push(p);
 socket.on('error',()=>{if(!closing)errors.push('socket error');});
 socket.on('close',()=>{if(!closing)errors.push('unexpected socket close');});
 socket.on('message',raw=>{
  try{
   const frame=JSON.parse(raw.toString());
   if(frame.type==='error')throw Error(frame.message);
   if(frame.type!=='state')return;
   if(!p.head)joinLatency.push(wall()-p.joinAt);
   if(p.head&&(p.head.roomId!==frame.roomId||frame.revision<=p.head.revision))throw Error('room or revision divergence');
   p.head={...frame,at:wall()};
  }catch(e){if(!closing)errors.push(String(e.message));}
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
  return !x.game.over&&x.deadline-Date.now()>2200&&group.every(p=>p.head.revision===x.revision)?x:null;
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
 const steady=wall();let minimum=openSockets(),peakWriter=0;const groups=cells[0].rooms;
 const sample=setInterval(()=>{minimum=Math.min(minimum,openSockets());peaks.rss=Math.max(peaks.rss,process.memoryUsage().rss);},100);
 let reading=true,readError=null;
 const monitor=(async()=>{while(reading){try{
   const {rows:[x]}=await cells[0].op.query("SELECT count(*)::int n FROM pg_stat_activity WHERE usename=$1 AND backend_type='client backend'",[role]);
   peakWriter=Math.max(peakWriter,x.n);
 }catch(e){readError=e;break;}await sleep(100);}})();
 try{
  for(let wave=0;wave<2;wave++){
   const began=performance.now();
   // Pace at 50 scheduled room actions per second; each room at most once.
   await Promise.allSettled(groups.map(async(g,i)=>{
    await sleep(Math.max(0,began+i*20-performance.now()));
    await oneRoll(g);
   })).then(values=>{const error=values.find(x=>x.status==='rejected');if(error)throw error.reason;});
   if(wave===0)await sleep(650);
  }
  await sleep(4000);
 }finally{clearInterval(sample);reading=false;await monitor;}
 if(readError)throw readError;
 if(errors.length)throw Error(errors[0]);
 assert.equal(minimum,prior);assert.equal(rollLatency.length,2*groups.length);
 const before=await Promise.all(cells.map(c=>c.op.query(`SELECT (SELECT count(*)::int FROM lg_p5p_game.rooms) AS rooms,
 (SELECT count(*)::int FROM lg_p5p_game.turn_receipts) AS receipts,
 (SELECT count(*)::int FROM lg_p5p_game.turn_receipts WHERE event_type='roll') AS rolls,
 (SELECT count(*)::int FROM lg_p5p_game.turn_receipts WHERE event_type='timeout') AS timeouts,
 (SELECT coalesce(sum(revision),0)::int FROM lg_p5p_game.rooms) AS revisions,
 (SELECT used FROM lg_p5p_scope.receipt_budget) AS budget`)));
 const totals=before[0].rows[0];
 assert.equal(totals.rooms,groups.length);assert.equal(totals.rolls,groups.length*2);
 assert.equal(totals.receipts,totals.rolls+totals.timeouts);
 assert.equal(totals.receipts,totals.revisions);assert.equal(totals.receipts,totals.budget);
 const result={event:'steady',cells:cellsN,verifiedMinimumSockets:minimum,activeRooms:groups.length,phaseMs:wall()-steady,
  rollToAllFourMs:lat(rollLatency),durable:totals,peakWriterConnections:peakWriter,runnerRssBytes:peaks.rss,eventLoopP99Ms:Math.round(h.percentile(99)/1e6)};
 assert.ok(peakWriter>0&&peakWriter<=10,"sampled writer count "+peakWriter);
 console.log(JSON.stringify(result));
 closing=true;
 for(const {c} of children)c.kill('SIGTERM');
 for(const {done} of children)assert.deepEqual(await timeout(done,5500,'listener drain timeout'),[0,null]);
 console.log(JSON.stringify({event:'checkout',listeners:checkout}));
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
