'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {once}=require('node:events'),{fork}=require('node:child_process');
const {setTimeout:sleep}=require('node:timers/promises');
const {Client}=require('pg'),{WebSocket}=require('ws');
const {render}=require('../catalog/render-catalog.cjs');
const path=require('node:path'),fs=require('node:fs');
const root=['../private-sg100-dist','../../../private-sg100-dist'].map(p=>path.resolve(__dirname,p))
 .find(p=>fs.existsSync(path.join(p,'compiled-run.json')))+path.sep;
const {manifest,tickets}=require(root+'private-qa-contract.cjs');
const {proveStartup}=require(root+'startup-admission.cjs');
const {runHundred}=require(root+'private-runner.cjs');
const {run,role,runtimeBase}=require(root+'compiled-run.json');
const u=new URL(process.env.LUCKY_CATALOG_OPERATOR_URL);
assert.equal(u.hostname,'127.0.0.1');assert.equal(u.pathname,'/lucky_catalog_qa');
assert.equal(u.username,'lucky_catalog_operator');
test('SG100: exact package on two listeners, 25 rooms, durable writes and exact teardown',{timeout:35000},async t=>{
 const op=new Client({connectionString:u.href,connectionTimeoutMillis:1000});
 await op.connect();t.after(()=>op.end());
 const roster=Array.from({length:100},()=>randomUUID());
 const ref='tpwmcozkzlvolehozzri',catalog={run,ref,db:'lucky_catalog_qa',uids:roster};
 const {role:renderRole,sql}=render(catalog,'prepare');assert.equal(renderRole,role);
 await op.query(sql);
 await assert.rejects(op.query(sql),{code:'P0001'});await op.query('ROLLBACK');
 assert.equal((await op.query('SELECT count(*)::int n FROM lg_p5p_scope.roster')).rows[0].n,100);
 assert.throws(()=>render({...catalog,uids:roster.slice(0,20)},'prepare'),/INVALID_CATALOG_MANIFEST/);
 const marker=(await op.query('SELECT intake_stop,expiry FROM lg_p5p_scope.marker')).rows[0];
 const pw=randomBytes(20).toString('hex');
 await op.query(`ALTER ROLE ${role} LOGIN PASSWORD '${pw}' VALID UNTIL '${marker.expiry.toISOString()}'`);
 const dsn=new URL(u.href);dsn.username=role;dsn.password=pw;
 const w=new Client({connectionString:dsn.href,connectionTimeoutMillis:1000});
 await w.connect();let writerOpen=true;t.after(async()=>{if(writerOpen)await w.end();});
 const compiledScope={run,ref,runtimeBase,roster,intake:marker.intake_stop.getTime(),expiry:marker.expiry.getTime(),timer:1200,
  armedAt:Date.now()-1000,project:'5d695e45-30fe-4b08-b0d0-0b0d250937eb',releaseSha:'a'.repeat(40),region:'asia-southeast1-eqsg3a',
  environmentName:'qa-sg100-'+run.slice(0,8),environment:randomUUID(),services:{a:randomUUID(),b:randomUUID(),runner:randomUUID()},
  maxRooms:25,maxConnections:100,maxTurns:4,urls:['ws://127.0.0.1:1111/ws','ws://127.0.0.1:1112/ws']};
 assert.deepEqual(await proveStartup(w,compiledScope),{scopeVerified:true,players:100,rooms:25});
 await assert.rejects(w.query('SELECT * FROM game.rooms'),{code:'42501'});
 await assert.rejects(w.query('SELECT * FROM lg_p5p_game.score_events'),{code:'42501'});
 await assert.rejects(w.query('UPDATE lg_p5p_scope.marker SET room_limit=26'),{code:'42501'});
 const key=randomBytes(32).toString('hex');
 const children=[];
 async function worker(side){
  const child=fork(path.join(__dirname,'preload.cjs'),[],{env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,PORT:'0',
   LUCKY_LOCAL_WRITER:dsn.href,LUCKY_LOCAL_SCOPE:JSON.stringify(compiledScope),LUCKY_LOCAL_SIDE:side,LUCKY_LOCAL_KEY:key},
   stdio:['ignore','ignore','pipe','ipc']});
  const exit=once(child,'exit');let log='';
  child.stderr.on('data',chunk=>{if(log.length<8000)log+=chunk;});
  children.push({child,exit});
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');await exit;});
  const result=await Promise.race([once(child,'message').then(([m])=>m),
   exit.then(()=>{throw Error('fixture listener exited: '+log);}),sleep(5000,undefined,{ref:false}).then(()=>{throw Error('listener readiness deadline');})]);
  assert.equal((await fetch('http://127.0.0.1:'+result.port+'/health',{signal:AbortSignal.timeout(2000)})).status,200);
  return 'ws://127.0.0.1:'+result.port+'/ws';
 }
 const urls=await Promise.all(['a','b'].map(worker));
 const m=manifest({...compiledScope,urls},{loopback:true}),auth=tickets(m,key);
 function refused(i,headers){
  return new Promise((resolve,reject)=>{
   const ws=new WebSocket(urls[i],{handshakeTimeout:1500,headers,followRedirects:false});
   ws.once('error',e=>String(e.message).includes('401')?resolve(true):reject(e));
   ws.once('open',()=>{ws.terminate();reject(Error('fixture over-cap upgrade accepted'));});
  });
 }
 await Promise.all([refused(0),refused(1)]);
 let extra;
 const rpt=await runHundred(m,{header:auth.header,issue(uid,side){
  // First ticket issue happens only after all 100 sockets have opened.
  extra??=Promise.all(['a','b'].map((k,i)=>refused(i,{'x-lucky-qa-admission':auth.header(k)})));
  extra.catch(()=>{});
  return auth.issue(uid,side);
 }});
 await extra;
 await assert.rejects(runHundred(m,auth),/ALREADY_STARTED/);
 assert.deepEqual([rpt.attempts,rpt.opened,rpt.rooms,rpt.initialFrames,rpt.rollFrames,rpt.rollRoomLatency.n],[100,100,25,100,400,100]);
 assert.ok(rpt.firstRoomReadyMs<=rpt.readyMs&&rpt.firstTurnSlackMs>=1000);
 assert.ok(rpt.roomReadySpreadMs>=0&&rpt.maxWaveDispatchSkewMs>=0);
 const receipt=(await op.query("SELECT count(*)::int n,count(DISTINCT room_id)::int rooms,min(revision)::int first,max(revision)::int last FROM lg_p5p_game.turn_receipts")).rows[0];
 assert.deepEqual(receipt,{n:100,rooms:25,first:1,last:4});
 assert.deepEqual((await op.query("SELECT count(*)::int n,count(*) FILTER(WHERE revision=4)::int rev4 FROM lg_p5p_game.rooms")).rows[0],{n:25,rev4:25});
 assert.equal((await op.query('SELECT count(*)::int n FROM lg_p5p_scope.rooms')).rows[0].n,25);
 assert.equal((await op.query('SELECT count(*)::int n FROM lg_p5p_game.score_events')).rows[0].n,0);
 const id=(await op.query('SELECT room_id FROM lg_p5p_game.rooms LIMIT 1')).rows[0].room_id;
 await assert.rejects(w.query('UPDATE lg_p5p_game.rooms SET revision=5 WHERE room_id=$1',[id]),{code:'P5112'});
 await assert.rejects(op.query(render({...catalog,run:randomUUID()},'retire').sql),{code:'P0001'});await op.query('ROLLBACK');
 await op.query(render(catalog,'retire').sql);
 await assert.rejects(op.query(render(catalog,'drop').sql),{code:'P0001'});await op.query('ROLLBACK');
 await w.end();writerOpen=false;
 for(const c of children)c.child.kill('SIGTERM');
 await Promise.all(children.map(async c=>assert.deepEqual(await c.exit,[0,null])));
 await op.query(render(catalog,'drop').sql);
 const zero=(await op.query("SELECT (SELECT count(*)::int FROM pg_namespace WHERE nspname LIKE 'lg_p5p_%') schemas,(SELECT count(*)::int FROM pg_roles WHERE rolname LIKE 'lg_p5p_%') roles,(SELECT count(*)::int FROM pg_stat_activity WHERE usename LIKE 'lg_p5p_%') sessions")).rows[0];
 assert.deepEqual(zero,{schemas:0,roles:0,sessions:0});
 assert.deepEqual((await op.query('SELECT status FROM game.rooms')).rows,[{status:'previous-staging'}]);
 t.diagnostic('SG100_NATIVE '+JSON.stringify({...rpt,receipts:receipt.n,overCapRejected:2,workersStopped:2,zero}));
});
