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
assert.ok(cellsN>=1&&cellsN<=10&&Number.isInteger(cellsN)&&basePort>=55000&&basePort+cellsN<56000);
assert.ok(!Object.keys(process.env).some(x=>x.startsWith('RAILWAY_')));
const clients=[],children=[],dbs=[],errors=[],cells=[],rollLatency=[],joinLatency=[],peaks={rss:0};
let closing=false;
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
 const roster=Array.from({length:100},()=>randomUUID()),ref='tpwmcozkzlvolehozzri';
 const sqlConfig={run,ref,db:'lucky_catalog_qa',uids:roster};
 await op.query(render(sqlConfig,'prepare').sql);
 const marker=(await op.query('SELECT intake_stop,expiry FROM lg_p5p_scope.marker')).rows[0];
 const pass=randomBytes(20).toString('hex');
 await op.query(`ALTER ROLE ${role} LOGIN PASSWORD '${pass}' VALID UNTIL '${marker.expiry.toISOString()}'`);
 const write=new URL(u.href);write.username=role;write.password=pass;
 const scope={run,ref,runtimeBase,roster,intake:+marker.intake_stop,expiry:+marker.expiry,timer:1200,
  armedAt:Date.now()-1000,project:'5d695e45-30fe-4b08-b0d0-0b0d250937eb',releaseSha:'a'.repeat(40),region:'asia-southeast1-eqsg3a',
  environmentName:'qa-sgsoak-'+run.slice(0,8),environment:randomUUID(),services:{a:randomUUID(),b:randomUUID(),runner:randomUUID()},
  maxRooms:25,maxConnections:100,maxTurns:1200,urls:['ws://127.0.0.1:1111/ws','ws://127.0.0.1:1112/ws']};
 async function listener(side){
  const c=fork(path.join(__dirname,'preload.cjs'),[],{
   env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,PORT:'0',LUCKY_REHEARSAL_RUNTIME:root,
    LUCKY_LOCAL_WRITER:write.href,LUCKY_LOCAL_SCOPE:JSON.stringify(scope),LUCKY_LOCAL_SIDE:side,LUCKY_LOCAL_KEY:key},
   stdio:['ignore','ignore','pipe','ipc']});
  let logs='';c.stderr.on('data',bytes=>{logs=(logs+bytes).slice(-1000);});
  const done=once(c,'exit');children.push({c,done});
  const [{port}]=await timeout(Promise.race([once(c,'message'),done.then(()=>{throw Error('Listener exited before readiness: '+logs);})]),13000,'Listener boot timeout');
  assert.ok(Number.isInteger(port)&&port>0&&port<65536);
  const base='127.0.0.1:'+port;
  assert.equal((await fetch('http://'+base+'/health',{signal:AbortSignal.timeout(3000)})).status,200);
  return 'ws://'+base+'/ws';
 }
 const key=randomBytes(32).toString('hex'),urls=await Promise.all(['a','b'].map(listener));
 const m=manifest({...scope,urls},{loopback:true}),auth=tickets(m,key);
 return {op,auth,urls,roster,sqlConfig,peers:[],rooms:[]};
}
async function join(cell,i){
 const side=i%2?'b':'a',uid=cell.roster[i],url=cell.urls[i%2],socket=new WebSocket(url,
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
async function fill(cell){
 for(let i=0;i<100;i+=4){
  await Promise.all([0,1,2,3].map(j=>join(cell,i+j)));
  await sleep(50);
 }
 await until(()=>cell.peers.length===100&&cell.peers.every(p=>p.head?.event?.type==='start'),6500,'100 seats not ready');
 const groups=new Map();
 for(const p of cell.peers){
  const s=p.head,room=groups.get(s.roomId)??Array(4).fill(null);
  assert.equal(room[s.seat],null);room[s.seat]=p;groups.set(s.roomId,room);
 }
 cell.rooms=[...groups.values()];
 assert.equal(cell.rooms.length,25);
 assert.ok(cell.rooms.every(p=>p.every(Boolean)));
}
async function oneRoll(group){
 const start=group[0].head;
 assert.equal(start.game.over,false);
 assert.ok(group.every(x=>x.head.revision===start.revision));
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
 const stages=[...new Set([1,3,6,cellsN].filter(n=>n<=cellsN))].sort((a,b)=>a-b);
 let prior=0;const phases=[];
 for(const n of stages){
  const began=wall(),counts=joinLatency.length;
  await Promise.all(cells.slice(prior,n).map(fill));prior=n;
  assert.equal(openSockets(),n*100);
  const phase={event:'ramp',cells:n,sockets:openSockets(),rooms:n*25,readyMs:wall()-began,joinToFirstStateMs:lat(joinLatency.slice(counts))};
  phases.push(phase);console.log(JSON.stringify(phase));
 }
 const steady=wall();let minimum=openSockets();const groups=cells.flatMap(c=>c.rooms);
 const sample=setInterval(()=>{minimum=Math.min(minimum,openSockets());peaks.rss=Math.max(peaks.rss,process.memoryUsage().rss);},100);
 try{
  for(let wave=0;wave<2;wave++){
   // Spread source work across cells. Never overlap actions in a single room.
   for(let room=0;room<25;room++){
    await Promise.all(cells.map(c=>oneRoll(c.rooms[room])));await sleep(18);
   }
   if(wave===0)await sleep(1500);
  }
  await sleep(4000);
 }finally{clearInterval(sample);}
 if(errors.length)throw Error(errors[0]);
 assert.equal(minimum,cellsN*100);assert.equal(rollLatency.length,2*groups.length);
 const before=await Promise.all(cells.map(c=>c.op.query(`SELECT (SELECT count(*)::int FROM lg_p5p_game.rooms) AS rooms,
 (SELECT count(*)::int FROM lg_p5p_game.turn_receipts) AS receipts,
 (SELECT coalesce(sum(revision),0)::int FROM lg_p5p_game.rooms) AS revisions,
 (SELECT used FROM lg_p5p_scope.receipt_budget) AS budget`)));
 for(const x of before)assert.deepEqual(x.rows[0],{rooms:25,receipts:50,revisions:50,budget:50});
 const result={event:'steady',cells:cellsN,verifiedMinimumSockets:minimum,activeRooms:groups.length,phaseMs:wall()-steady,
  rollToAllFourMs:lat(rollLatency),receipts:50*cellsN,revisions:50*cellsN,runnerRssBytes:peaks.rss,eventLoopP99Ms:Math.round(h.percentile(99)/1e6)};
 console.log(JSON.stringify(result));
 closing=true;
 for(const {c} of children)c.kill('SIGTERM');
 for(const {done} of children)assert.deepEqual(await timeout(done,5500,'listener drain timeout'),[0,null]);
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
