'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {Pool}=require('pg');
const {fork}=require('node:child_process');
const {randomBytes}=require('node:crypto');
const {verifyWriter,writerRoleForBinding,verifyWriterExpiry}=require('../../backend/railway/staging-free4-scope.cjs');
const pg=require('pg'),fs=require('node:fs');
const {performance}=require('node:perf_hooks');
const profiling=process.env.LUCKY_QA_PHASES==='1';
const {renderScopedSQL}=require('./render-scoped-sql.cjs');
const {readHosted,authenticate}=require('../../backend/railway/staging-free4-host.cjs');
const {rosterDigest,REF,PROJECT,ENV,SERVICE,POOL_HOST}=require('../../backend/railway/staging-free4-preflight.cjs');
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
 const ids=tickets.map((_,i)=>uid(offset+i));
 const cfg={roomId:uid(90),bindingId:uid(91),roster:ids.slice(0,4),cutoffMs:Date.now()+(profiling?45000:12000)};
 const writerRole=writerRoleForBinding(cfg.bindingId);
 const workerURL=new URL(process.env.LUCKY_QA_WORKER_URL);
 workerURL.username=writerRole;
 await pool.query('INSERT INTO auth.users SELECT unnest($1::uuid[])',[ids]);
 await pool.query(`INSERT INTO game.players(uid,display_name,name_key)
 SELECT uid,'Fixed QA '||n,'fixed qa '||n FROM unnest($1::uuid[]) WITH ORDINALITY x(uid,n)`,[ids]);
 await pool.query(`CREATE TABLE game.staging_acceptance_binding(project_ref text NOT NULL,room_id uuid NOT NULL,cutoff_ms bigint NOT NULL)`);
 await pool.query("INSERT INTO game.rooms(room_id,mode,seats,game_state,status) VALUES($1,'free','[]','{}','closed'),($2,'free',$3,'{}','finished')",
  [uid(120),uid(121),JSON.stringify(cfg.roster.map(uid=>({uid})))]);
 await pool.query("INSERT INTO game.staging_acceptance_binding VALUES($1,$2,1)",[REF,uid(120)]);
 async function operator(which,overrides={}){
  const p=await pool.connect(),v={...cfg,...overrides};
  try{
   await p.query('BEGIN');
   for(const [k,x] of Object.entries({bind:v.bindingId,room:v.roomId,roster:v.roster.join(','),cutoff:String(v.cutoffMs)}))
    await p.query('SELECT set_config($1,$2,true)',['lucky.p5_'+k,x]);
   await p.query(renderScopedSQL(fs.readFileSync(path.join(__dirname,which+'.PROPOSAL.sql'),'utf8'),v.bindingId));
   await p.query('COMMIT');
  }catch(e){await p.query('ROLLBACK');throw e;}finally{p.release();}
 }
 await assert.rejects(operator('PREPARE',{roster:ids.slice(1,5)}),/P5 prepare guard refused/);
 await operator('PREPARE');
 const pw=workerURL.password;
 assert.match(pw,/^[a-f0-9]{40}$/);
 const arm=async ms=>pool.query("ALTER ROLE "+writerRole+" LOGIN PASSWORD '"+pw+"' VALID UNTIL '"+new Date(ms).toISOString()+"'");
 await arm(cfg.cutoffMs+1000);
 const root=path.resolve(__dirname,'../..');
 const makeEnv=(v=cfg)=>({LUCKY_P5_SHARED_RUNTIME:'true',RAILWAY_PROJECT_ID:PROJECT,RAILWAY_ENVIRONMENT_ID:ENV,
  RAILWAY_SERVICE_ID:SERVICE,RAILWAY_ENVIRONMENT_NAME:'staging',SUPABASE_URL:'https://'+REF+'.supabase.co',
  SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic_hosted_qa',PG_SSL_ROOT_CERT_PATH:path.join(root,'prod-ca-2021.crt'),
  LUCKY_P5_QA_UIDS:v.roster.join(','),LUCKY_P5_BINDING_ID:v.bindingId,LUCKY_P5_ROOM_ID:v.roomId,
  LUCKY_P5_CUTOFF_MS:String(v.cutoffMs),
  LUCKY_P5_WRITER_DATABASE_URL:'postgresql://'+writerRoleForBinding(v.bindingId)+'.'+REF+':not-a-real-credential@'+POOL_HOST+':5432/postgres'});
 const host=readHosted(makeEnv());
 assert.equal(host.scope.writerRole,writerRole);
 assert.throws(()=>readHosted({...makeEnv(),LUCKY_P5_WRITER_DATABASE_URL:
  makeEnv().LUCKY_P5_WRITER_DATABASE_URL.replace(writerRole,'lucky_p5_qa_write_lab')}),{code:'P5_HOST_WRITER_TARGET'});
 assert.throws(()=>readHosted({...makeEnv(),LUCKY_P5_WRITER_DATABASE_URL:
  makeEnv().LUCKY_P5_WRITER_DATABASE_URL.replace(writerRole,writerRoleForBinding(uid(87)))}),{code:'P5_HOST_WRITER_TARGET'});
 const known={id:ids[0],aud:'authenticated',is_anonymous:false,email_confirmed_at:'fixture',
  app_metadata:{provider:'google'},identities:[{provider:'google',user_id:ids[0]}]};
 const mock=u=>async()=>({ok:true,json:async()=>u});
 assert.deepEqual(await authenticate(host,{accessToken:tickets[0]},{fetcher:mock(known)}),{uid:ids[0]});
 await assert.rejects(authenticate(host,{accessToken:tickets[0]},{fetcher:mock({...known,identities:[...known.identities,{provider:'email'}]})}),{code:'P5_HOST_QA_DENIED'});
 assert.throws(()=>readHosted({...makeEnv(),RAILWAY_ENVIRONMENT_NAME:'production'}),{code:'P5_WRONG_RAILWAY_TARGET'});
 async function worker({override={},expectedFailure=null}={}){
  const child=fork(path.join(root,'railway-runtime/backend/railway/secure-server.cjs'),[],{
   execArgv:['--require',path.join(__dirname,'preload.cjs')],
   env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,PORT:'0',LUCKY_QA_WORKER_URL:workerURL.toString(),
    ...makeEnv({...cfg,...override}),LUCKY_P5_JOIN_PHASES:process.env.LUCKY_QA_JOIN_PHASE_TELEMETRY,LUCKY_QA_PHASES:process.env.LUCKY_QA_PHASES,
    LUCKY_QA_PHASE_RX:process.env.LUCKY_QA_PHASE_RX,LUCKY_QA_PHASE_AUTH:process.env.LUCKY_QA_PHASE_AUTH,LUCKY_QA_TICKETS:JSON.stringify(Object.fromEntries(tickets.map((ticket,i)=>[ticket,uid(offset+i)])))},
   stdio:['ignore','pipe','pipe','ipc']
  });
  const end=once(child,'exit');let log='';
  for(const stream of [child.stderr,child.stdout])stream.on('data',x=>{log=(log+x).slice(-3000);});
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await within(end,3500,'shutdown timeout').catch(()=>child.kill('SIGKILL'));}await end;});
  if(expectedFailure){
   let listened=false;
   child.on('message',m=>{if(m.port)listened=true;});
   const [code]=await within(end,4000,'invalid worker did not fail closed');
   assert.equal(code,1);assert.equal(listened,false);assert.match(log,new RegExp(expectedFailure));
   return;
  }
  const [{port}]=await within(Promise.race([once(child,'message'),end.then(()=>{throw Error(log);})]),5000,'listener missing');
  assert.equal((await fetch('http://127.0.0.1:'+port+'/health',{signal:AbortSignal.timeout(1800)})).status,200);
  async function phase(op){
   const old=once(child,'message');child.send({op});
   const [reply]=await within(old,2500,'phase IPC missing');assert.equal(reply.op,op);return reply;
  }
  return {port,pid:child.pid,log:()=>log,phase,retired:()=>within(end,6500,'cutoff did not stop worker')};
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
 await worker({expectedFailure:'P5_HOST_ROLE_EXPIRY'});
 await arm(cfg.cutoffMs);
 const a=await worker(),b=await worker();assert.notEqual(a.pid,b.pid);
 // The exact deployed UI uses a shared persistent Supabase client unless
 // this response enables independent PKCE/sessionStorage for each QA tab.
 for(const w of [a,b]){
  const response=await fetch('http://127.0.0.1:'+w.port+'/api/supabase-config',{signal:AbortSignal.timeout(1000)});
  assert.equal(response.status,200);
  const config=await response.json();
  assert.equal(config.url,'https://'+REF+'.supabase.co');
  assert.equal(config.pilotTabIsolation,true,'four simultaneous Google sessions require tab isolation');
 }
 return {a,b,pool,connect,worker,cfg,operator,workerURL,writerRole,host};
}



test('packaged two-listener fixed-room Free4 uses dedicated writer; expiry shuts both listeners and DB writes', {timeout:24000},async t=>{
 const {a,b,pool,connect,cfg,worker,operator,workerURL,writerRole,host}=await fixture(t);
 const writer=new pg.Client(workerURL.toString());
 await writer.connect(); t.after(()=>writer.end().catch(()=>{}));
 await verifyWriter(writer,host.scope);
 await verifyWriterExpiry(writer,host.scope);
 await worker({override:{roomId:uid(88)},expectedFailure:'P5_SCOPE_MARKER_MISMATCH'});
 await pool.query('CREATE POLICY p5_fixture_drift ON qa_roll_relay.commands FOR SELECT TO PUBLIC USING(false)');
 try{await assert.rejects(verifyWriter(writer,host.scope),{code:'P5_SCOPE_POLICY_DRIFT'});}
 finally{await pool.query('DROP POLICY p5_fixture_drift ON qa_roll_relay.commands');}
 assert.equal((await writer.query('SELECT count(*)::int n FROM game.rooms')).rows[0].n,0);
 assert.equal((await writer.query('SELECT count(*)::int n FROM game.players')).rows[0].n,4);
 await assert.rejects(writer.query("INSERT INTO qa_durable_match.waiting(uid,mode,generation,expires_at) VALUES($1,'free',$2,clock_timestamp()+interval '1 second')",[uid(4),uid(80)]),{code:'42501'});
 const outsider=await connect(b,4); outsider.join();await outsider.wait(m=>m.type==='error');
 const sockets=[];
 for(let i=0;i<4;i++){
  const c=await connect(i%2?a:b,i);sockets.push(c);c.join();
  if(i<3)await c.wait(x=>x.type==='waiting');
 }
 const joined=await Promise.all(sockets.map(c=>c.wait(m=>m.event?.type==='start',4500)
  .catch(e=>{throw Error(e.message+' | '+a.log()+' | '+b.log());})));
 assert.deepEqual(joined.map(x=>[x.roomId,x.seat]),[0,1,2,3].map(i=>[cfg.roomId,i]));
 const steady=Date.now();
 await delay(125);
 for(let actor=0;actor<4;actor++){
  sockets[actor].send({type:'roll'});
  const rev=actor+1;
  const packets=await Promise.all(sockets.map(c=>c.wait(m=>m.event?.type==='roll'&&m.revision===rev,3200)
    .catch(e=>{throw Error(e.message+' | '+a.log()+' | '+b.log());})));
  assert.equal(packets[0].event.actor,actor);
  packets.forEach((m,i)=>{assert.equal(m.seat,i);assert.deepEqual(m.game,packets[0].game);});
 }
 const rollCycleMs=Date.now()-steady;
 for(const w of [a,b]){
  const raw=w.log().split('\n').filter(l=>l.startsWith('P5_JOIN_PHASE_V1 '));
  if(process.env.LUCKY_QA_JOIN_PHASE_TELEMETRY!=='true'){assert.deepEqual(raw,[]);continue;}
  assert.equal(raw.length,1);
  const report=JSON.parse(raw[0].slice('P5_JOIN_PHASE_V1 '.length));
  assert.equal(report.event,'first');
  for(const phase of ['auth','player','register','register_checkout','register_lock','allocate','allocate_checkout',
   'seat_bind','join_to_wait','join_to_state'])
   assert.ok(report.phases[phase]?.n>0,phase);
  assert.ok([1,2].includes(report.phases.join_to_state.n));
  assert.equal(report.phases.auth.n,2); // rejected outsider is not sampled
  assert.equal(report.phases.seat_bind.n,2);
  assert.ok(!raw[0].includes(cfg.roomId)&&!cfg.roster.some(uid=>raw[0].includes(uid)));
 }
 const live=await pool.query('SELECT room_id,revision::int FROM game.rooms ORDER BY revision');
 assert.deepEqual(live.rows,[{room_id:uid(120),revision:0},{room_id:uid(121),revision:0},{room_id:cfg.roomId,revision:4}]);
 assert.deepEqual([...new Map(joined.map(p=>[p.qaListener,joined.filter(q=>q.qaListener===p.qaListener).length])).values()].sort(),[2,2]);
 const audit=(a.log()+b.log()).split('P5_QA_DELIVERY ').slice(1).map(x=>JSON.parse(x.split('\n')[0]));
 assert.equal(audit.length,4);
 for(const entry of audit){
  assert.deepEqual(Object.keys(entry).sort(),['event','listener','revision','seat']);
  assert.equal(entry.event,'start');
  assert.equal(entry.revision,0);
  assert.equal(entry.listener,joined[entry.seat].qaListener);
 }
 const closing=sockets.map(c=>once(c.ws,'close'));
 const ends=await within(Promise.all(closing),Math.max(1000,cfg.cutoffMs-Date.now()+1600),'deadline did not close live sockets');
 assert.deepEqual(ends.map(x=>x[0]),[4001,4001,4001,4001]);
 for(const w of [a,b])assert.equal((await fetch('http://127.0.0.1:'+w.port+'/health',{signal:AbortSignal.timeout(1000)})).status,503);
 assert.equal((await writer.query('SELECT count(*)::int n FROM game.rooms')).rows[0].n,0);
 assert.equal((await writer.query('UPDATE game.rooms SET revision=5 WHERE room_id=$1',[cfg.roomId])).rowCount,0);
 await assert.rejects(writer.query("INSERT INTO qa_durable_match.waiting(uid,mode,generation,expires_at) VALUES($1,'free',$2,clock_timestamp()+interval '1 second')",[uid(0),uid(81)]),{code:'42501'});
 await assert.rejects(writer.query('SELECT * FROM game.score_events'),{code:'42501'});
 const counts=await pool.query(`SELECT (SELECT count(*)::int FROM game.turn_receipts WHERE room_id=$1) receipts,
 (SELECT count(*)::int FROM game.score_events) scores,(SELECT count(*)::int FROM qa_roll_relay.commands) commands`,[cfg.roomId]);
 assert.deepEqual(counts.rows,[{receipts:4,scores:0,commands:0}]);
 const lateLogin=new pg.Client(workerURL.toString());
 try{await assert.rejects(lateLogin.connect(),{code:'28P01'});}finally{await lateLogin.end().catch(()=>{});}
 await assert.rejects(operator('CLEANUP'),/P5 cleanup guard refused/);
 const retired=await Promise.all([a.retired(),b.retired()]);
 assert.deepEqual(retired,[[0,null],[0,null]]);
 for(const w of [a,b]){
  const reports=w.log().split('\n').filter(l=>l.startsWith('P5_JOIN_PHASE_V1 '))
   .map(l=>JSON.parse(l.slice('P5_JOIN_PHASE_V1 '.length)));
  if(process.env.LUCKY_QA_JOIN_PHASE_TELEMETRY!=='true'){assert.deepEqual(reports,[]);continue;}
  assert.deepEqual(reports.map(x=>x.event),['first','final']);
  assert.equal(reports[1].phases.join_to_state.n,2);
 }
 await writer.end();
 await pool.query('ALTER ROLE '+writerRole+' NOLOGIN PASSWORD NULL');
 await assert.rejects(operator('CLEANUP',{bindingId:uid(88)}),/P5 cleanup guard refused/);
 await operator('CLEANUP');
 assert.deepEqual((await pool.query('SELECT room_id,revision::int FROM game.rooms ORDER BY room_id')).rows,
  [{room_id:uid(120),revision:0},{room_id:uid(121),revision:0}]);
 assert.deepEqual((await pool.query("SELECT to_regnamespace('qa_p5_scope')::text s,to_regrole($1)::text r",[writerRole])).rows,[{s:null,r:null}]);
 t.diagnostic('host-target Free4 2+2 / four roll receipts / zero score, 4-roll sync '+rollCycleMs+'ms; real cutoff and guarded local cleanup');
});

test('profile first playable state under isolated matched inputs', {timeout:44000,skip:!profiling}, async t=>{
 const {a,b,connect,pool,cfg}=await fixture(t);
 const workers=[a,b];await Promise.all(workers.map(w=>w.phase('phase-arm')));
 const ordered=process.env.LUCKY_QA_PHASE_ORDER==='ordered';
 const samples=[];
 async function enter(i){
  const openAt=performance.now(),c=await connect(workers[i%2],i);
  const sent=performance.now();c.join();samples[i]={c,openAt,sent};
  if(ordered&&i<3)await c.wait(x=>x.type==='waiting',12000);
 }
 if(ordered){for(let i=0;i<4;i++)await enter(i);}
 else await Promise.all([0,1,2,3].map(enter));
 const state=await Promise.allSettled(samples.map(({c})=>c.wait(x=>x.type==='state',26000)));
 const snap=await Promise.all(workers.map(w=>w.phase('phase-read')));
 if(state.some(x=>x.status!=='fulfilled')){
  const counts={};
  for(const {rows} of snap)for(const [name,,outcome] of rows){const k=name+':'+outcome;counts[k]=(counts[k]||0)+1;}
  t.diagnostic(JSON.stringify({timeout:true,counts,observed:state.map(x=>x.status==='fulfilled')}));
  assert.fail('one or more sockets did not receive a playable state before cutoff');
 }
 const states=state.map(x=>x.value);
 assert.ok(snap.every(x=>!x.clipped),'phase sampling clipped');
 assert.deepEqual(new Set(states.map(x=>x.roomId)),new Set([cfg.roomId]));
 assert.deepEqual(states.map(x=>x.seat).sort(),[0,1,2,3]);
 assert.ok(states.every(x=>x.event.type==='start'&&x.revision===0&&x.deadline>0));
 assert.equal(new Set(states.map(x=>x.deadline)).size,1);
 assert.deepEqual(states.map((x,i)=>x.qaListener===states[i%2].qaListener),[true,true,true,true]);
 assert.notEqual(states[0].qaListener,states[1].qaListener);
 assert.equal((await pool.query('SELECT count(*)::int n FROM game.rooms WHERE room_id=$1',[cfg.roomId])).rows[0].n,1);
 assert.equal((await pool.query('SELECT count(*)::int n FROM game.score_events')).rows[0].n,0);
 const latest=Math.max(...samples.map(x=>x.sent));
 const end=Math.max(...samples.map(({c},i)=>c.arrival.get(states[i])));
 const rounded=(n)=>Math.round(n*10)/10;
 const bins={};
 for(const {rows} of snap)for(const [name,ms,status] of rows){const key=name+':'+status;(bins[key]??=[]).push(ms);}
 const phases=Object.fromEntries(Object.entries(bins).map(([k,a])=>[k,{count:a.length,min:Math.min(...a),max:Math.max(...a)}]));
 const perClient=samples.map(({c,sent,openAt},i)=>{
  const wait=c.msgs.find(m=>m.type==='waiting'&&!m.preparing),pre=c.msgs.find(m=>m.type==='waiting'&&m.preparing);
  return {wsOpen:rounded(sent-openAt),joinToWaiting:wait?rounded(c.arrival.get(wait)-sent):null,
   joinToPreparing:pre?rounded(c.arrival.get(pre)-sent):null,
   preparingToState:pre?rounded(c.arrival.get(states[i])-c.arrival.get(pre)):null};
 });
 assert.equal(phases['authVerify:ok'].count,4);
 assert.equal(phases['register:ok'].count,4);
 assert.equal(phases['allocate:created'].count,1);
 if(process.env.LUCKY_QA_JOIN_PHASE_TELEMETRY==='true'){
  let reports=[];
  const until=performance.now()+1500;
  do{
   reports=workers.flatMap(w=>w.log().split('\n').filter(l=>l.startsWith('P5_JOIN_PHASE_V1 '))
    .map(l=>JSON.parse(l.slice('P5_JOIN_PHASE_V1 '.length))));
   if(reports.length===2)break;
   await delay(20);
  }while(performance.now()<until);
  assert.equal(reports.length,2);
  assert.ok(reports.every(x=>x.event==='first'&&x.phases.auth.n===2));
  const observed={};
  for(const label of ['auth','player','register','register_checkout','register_lock','allocate_checkout','join_to_state']){
   const rows=reports.map(x=>x.phases[label]).filter(Boolean);
   assert.ok(rows.length,label);
   observed[label]=[Math.min(...rows.map(y=>y.min)),Math.max(...rows.map(y=>y.max))];
  }
  assert.ok(observed.auth[0]>=Number(process.env.LUCKY_QA_PHASE_AUTH||0)-30);
  assert.ok(observed.player[0]>=Number(process.env.LUCKY_QA_PHASE_RX||0)-10);
  t.diagnostic('JOIN_PHASE_TELEMETRY '+JSON.stringify(observed));
 }
 t.diagnostic(JSON.stringify({order:ordered?'staggered':'burst',rx:Number(process.env.LUCKY_QA_PHASE_RX||0),
  auth:Number(process.env.LUCKY_QA_PHASE_AUTH||0),fourthToAll:rounded(end-latest),
  firstToAll:rounded(end-Math.min(...samples.map(x=>x.sent))),perClient,phases}));
});
