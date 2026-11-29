'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {fork}=require('node:child_process'),{once,EventEmitter}=require('node:events');
const {setTimeout:sleep}=require('node:timers/promises');
const {performance}=require('node:perf_hooks'),path=require('node:path'),fs=require('node:fs');
const kit=['..','../..'].map(x=>path.resolve(__dirname,x)).find(x=>fs.existsSync(path.join(x,'soak-cap.cjs')));
if(!kit)throw Error('missing QA harness directory');
const {supervise}=require(path.join(kit,'soak-supervisor.cjs'));
const {boundProbe}=require(path.join(kit,'soak-readback.cjs'));
const {localCap}=require(path.join(kit,'soak-cap.cjs'));
const {Client}=require('pg'),{WebSocket}=require('ws');
const {render}=require('./catalog.cjs'),{tickets}=require('./tickets.cjs');
const root=path.resolve(process.env.LUCKY_REHEARSAL_RUNTIME);
const {manifest}=require(path.join(root,'private-qa-contract.cjs'));
const {run,role,runtimeBase}=require(path.join(root,'compiled-run.json'));
const u=new URL(process.env.LUCKY_CATALOG_OPERATOR_URL);
a.equal(u.hostname,'127.0.0.1');a.equal(u.pathname,'/lucky_catalog_qa');a.equal(u.username,'lucky_catalog_operator');
async function within(p,ms,why){
 const ac=new AbortController();
 try{return await Promise.race([p,sleep(ms,null,{signal:ac.signal}).then(()=>{throw Error(why);})]);}
 finally{ac.abort();}
}
test('natural Free4 finishes and rematches using server random dice',{timeout:95000},async t=>{
 const op=new Client({connectionString:u.href,connectionTimeoutMillis:1200});
 await op.connect();t.after(()=>op.end());
 const roster=Array.from({length:100},()=>randomUUID()), ref='tpwmcozkzlvolehozzri';
 const catalog={run,ref,db:'lucky_catalog_qa',uids:roster};
 const cap=localCap(322);
 const {sql}=render(catalog,'prepare');
 a.ok(sql.trimEnd().endsWith('COMMIT;'));
 await op.query(sql.replace(/COMMIT;\s*$/,cap.install+'COMMIT;'));
 const marker=(await op.query('SELECT intake_stop,expiry FROM lg_p5p_scope.marker')).rows[0];
 const password=randomBytes(20).toString('hex');
 await op.query(`ALTER ROLE ${role} LOGIN PASSWORD '${password}' VALID UNTIL '${marker.expiry.toISOString()}'`);
 const dsn=new URL(u.href);dsn.username=role;dsn.password=password;
 const scope={run,ref,runtimeBase,roster,intake:+marker.intake_stop,expiry:+marker.expiry,timer:1200,
  armedAt:Date.now()-1000,project:'5d695e45-30fe-4b08-b0d0-0b0d250937eb',releaseSha:'a'.repeat(40),region:'asia-southeast1-eqsg3a',
  environmentName:'qa-sg100-'+run.slice(0,8),environment:randomUUID(),services:{a:randomUUID(),b:randomUUID(),runner:randomUUID()},
  maxRooms:25,maxConnections:100,maxTurns:4,urls:['ws://127.0.0.1:1111/ws','ws://127.0.0.1:1112/ws']};
 const key=randomBytes(32).toString('hex');
 const children=[];
 async function listener(side){
  const c=fork(path.join(__dirname,'preload.cjs'),[],{env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,
   LUCKY_REHEARSAL_RUNTIME:root,PORT:'0',LUCKY_LOCAL_WRITER:dsn.href,LUCKY_LOCAL_SCOPE:JSON.stringify(scope),
   LUCKY_LOCAL_SIDE:side,LUCKY_LOCAL_KEY:key,LUCKY_REHEARSAL_NATURAL:'1'},stdio:['ignore','ignore','pipe','ipc']});
  const end=once(c,'exit');
  children.push({c,end});
  let log='';c.stderr.on('data',b=>{log=(log+b).slice(-2500);});
  t.after(async()=>{if(c.exitCode===null&&c.signalCode===null)c.kill('SIGKILL');await end;});
  const [{port}]=await within(Promise.race([once(c,'message'),end.then(()=>{throw Error('worker exited: '+log);})]),5000,'worker boot timeout');
  a.equal((await fetch('http://127.0.0.1:'+port+'/health',{signal:AbortSignal.timeout(1500)})).status,200);
  return {side,log:()=>log,url:'ws://127.0.0.1:'+port+'/ws'};
 }
 const [left,right]=await Promise.all(['a','b'].map(listener));
 const m=manifest({...scope,urls:[left.url,right.url]},{loopback:true}),auth=tickets(m,key);
 const clients=roster.slice(0,8).map((uid,i)=>{
  const w=i%2?right:left;
  return {url:w.url,header:auth.header(w.side),ticket:auth.issue(uid,w.side),name:'Guarded '+i};
 });
 const traffic=fork(path.join(__dirname,'natural-child.cjs'),[],{env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,
  LUCKY_QA_TRAFFIC:JSON.stringify({clients})},stdio:['ignore','ignore','pipe','ipc']});
 t.after(()=>{if(traffic.exitCode===null&&traffic.signalCode===null)traffic.kill('SIGKILL');});
 const checkpoints=new Set();
 let stats,observed;
 traffic.on('message',x=>{stats={...x,capturedAt:performance.now(),reconnects:0};checkpoints.add(x.status);if(x.status==='natural-complete')observed=x.summary;});
 const probe=new Client({connectionString:u.href,statement_timeout:1000});
 await probe.connect();t.after(()=>probe.end());
 await probe.query('SET default_transaction_read_only=on');
 const state=boundProbe(probe,run);
 const waitMark=async (mark,ms)=>{
  const end=performance.now()+ms;
  while(!checkpoints.has(mark)){
   if(checkpoints.has('fault')||performance.now()>=end)throw Error('traffic fixture did not reach '+mark);
   await sleep(12);
  }
 };
 await waitMark('rooms-open',9000);
 // Sample only IPC received after the independent sample started, stamped
 // in the parent's clock domain. Start supervising before the first roll.
 const fresh=async()=>{
  const since=performance.now(),until=since+220;
  while(!stats||stats.capturedAt<since){if(performance.now()>until)throw Error('telemetry expired');await sleep(4);}
  return stats;
 };
 const monitored=supervise({child:traffic,durable:state,telemetry:fresh,
  config:{quietMs:3600,pollMs:180,queryMs:650,activeMs:77000,graceMs:240}});
 let endOfGuard;monitored.then(v=>{endOfGuard=v;},()=>{});
 const q=async(sql)=>(await op.query(sql)).rows;
 try{await waitMark('natural-complete',73500);}
 catch(e){throw Error(e.message+' '+JSON.stringify({seen:[...checkpoints],endOfGuard,logs:[left.log(),right.log()]}));}
 const n=observed.rollRoomMs.n;
 a.equal(observed.finishedMatches,2);a.equal(observed.rematches,2);
 a.deepEqual(await state(),{rooms:2,roomsCreated:4,revisionSum:n,receipts:n});
 a.equal(n,observed.rollsByMatch.reduce((a,b)=>a+b,0)+2);
 a.deepEqual(await q('SELECT used FROM lg_p5p_scope.receipt_budget'),[{used:n}]);
 a.deepEqual(stats.listeners,[4,4]);
 const [proof]=await q(`SELECT
   (SELECT count(*)::int FROM lg_p5p_game.rooms WHERE status='finished') finished,
   (SELECT count(*)::int FROM lg_p5p_game.score_events WHERE kind='win' AND points=10) wins,
   (SELECT count(*)::int FROM lg_p5p_game.score_events WHERE kind='lucky_box') boxes,
   (SELECT count(*)::int FROM lg_p5p_game.turn_receipts WHERE roll BETWEEN 1 AND 6 AND event_type='roll') rolls,
   (SELECT count(*)::int FROM lg_p5p_relay.connections c JOIN lg_p5p_game.rooms r ON c.room_id=r.room_id WHERE r.status='finished') old_bindings,
   (SELECT count(*)::int FROM lg_p5p_relay.commands) pending`);
 a.deepEqual({...proof,boxes:0},{finished:2,wins:2,boxes:0,rolls:n,old_bindings:0,pending:0});
 a.ok(proof.boxes>=0&&proof.boxes<=2);
 const byDie=await q('SELECT roll AS die,count(*)::int n FROM lg_p5p_game.turn_receipts GROUP BY roll ORDER BY roll');
 a.deepEqual(observed.diceHistogram,Array.from({length:6},(_,i)=>byDie.find(x=>x.die===i+1)?.n??0));
 const sup=await monitored;
 a.equal(sup.reason,'STOP_NO_DURABLE_PROGRESS');a.equal(sup.lastReceipts,n);a.equal(sup.childStopped,true);
 for(const {c} of children)c.kill('SIGTERM');
 for(const {end} of children)a.deepEqual(await within(end,3800,'worker shutdown'),[0,null]);
 await op.query(render(catalog,'retire').sql);
 const dr=render(catalog,'drop').sql;
 const dropAt='DROP TABLE lg_p5p_relay.commands';
 a.ok(dr.includes(dropAt));await op.query(dr.replace(dropAt,cap.cleanup+dropAt));
 const [zero]=await q("SELECT (SELECT count(*)::int FROM pg_namespace WHERE nspname LIKE 'lg_p5p_%') schemas,(SELECT count(*)::int FROM pg_roles WHERE rolname LIKE 'lg_p5p_%') roles,(SELECT count(*)::int FROM pg_stat_activity WHERE usename LIKE 'lg_p5p_%') sessions");
 a.deepEqual(zero,{schemas:0,roles:0,sessions:0});
 t.diagnostic('NATURAL_PROOF '+JSON.stringify({players:8,listeners:2,...observed,durable:proof,supervisor:sup,zero}));
});
