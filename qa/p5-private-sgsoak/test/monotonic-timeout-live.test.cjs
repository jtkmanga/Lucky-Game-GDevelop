'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {fork}=require('node:child_process'),{once,EventEmitter}=require('node:events');
const {setTimeout:sleep}=require('node:timers/promises');
const {performance}=require('node:perf_hooks'),path=require('node:path');
const fixtures=path.resolve(process.env.LUCKY_REHEARSAL_FIXTURE??path.join(__dirname,'..'));
const {render}=require(path.join(fixtures,'catalog/render-catalog.cjs'));
const {Client}=require('pg');
const root=path.resolve(process.env.LUCKY_REHEARSAL_RUNTIME);
const {manifest,tickets}=require(path.join(root,'private-qa-contract.cjs'));
const {run,role,runtimeBase}=require(path.join(root,'compiled-run.json'));
const u=new URL(process.env.LUCKY_CATALOG_OPERATOR_URL);
a.equal(u.hostname,'127.0.0.1');a.equal(u.pathname,'/lucky_catalog_qa');a.equal(u.username,'lucky_catalog_operator');
async function within(p,ms,why){
 const ac=new AbortController();
 try{return await Promise.race([p,sleep(ms,null,{signal:ac.signal}).then(()=>{throw Error(why);})]);}
 finally{ac.abort();}
}
test('integrated 100/25 reconnect and timeout with skewed runner wall clock',{timeout:455000},async t=>{
 const op=new Client({connectionString:u.href,connectionTimeoutMillis:1200});
 await op.connect();t.after(()=>op.end());
 const roster=Array.from({length:100},()=>randomUUID()), ref='tpwmcozkzlvolehozzri';
 const catalog={run,ref,db:'lucky_catalog_qa',uids:roster};
 await op.query(render(catalog,'prepare').sql);
 const marker=(await op.query('SELECT intake_stop,expiry FROM lg_p5p_scope.marker')).rows[0];
 const password=randomBytes(20).toString('hex');
 await op.query(`ALTER ROLE ${role} LOGIN PASSWORD '${password}' VALID UNTIL '${marker.expiry.toISOString()}'`);
 const dsn=new URL(u.href);dsn.username=role;dsn.password=password;
 const scope={run,ref,runtimeBase,roster,intake:+marker.intake_stop,expiry:+marker.expiry,timer:1200,
  armedAt:Date.now()-1000,project:'5d695e45-30fe-4b08-b0d0-0b0d250937eb',releaseSha:'a'.repeat(40),region:'asia-southeast1-eqsg3a',
  environmentName:'qa-sgsoak-'+run.slice(0,8),environment:randomUUID(),services:{a:randomUUID(),b:randomUUID(),runner:randomUUID()},
  maxRooms:25,maxConnections:100,maxTurns:1200,urls:['ws://127.0.0.1:1111/ws','ws://127.0.0.1:1112/ws']};
 const key=randomBytes(32).toString('hex');
 const children=[];
 async function listener(side){
  const c=fork(path.join(fixtures,'test/preload.cjs'),[],{env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,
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
 const {runSoak}=require(path.join(root,'private-runner.cjs'));
 let observed;
 const wall=Date.now;
 Date.now=()=>wall()-500; // only this runner, listener processes retain their clocks
 try{observed=await runSoak(m,auth,{duration:54000,cadence:800,exercise:true});}
 catch(e){t.diagnostic('TURNOVER_LISTENER_A '+left.log());t.diagnostic('TURNOVER_LISTENER_B '+right.log());throw e;}
 finally{Date.now=wall;}
 a.equal(observed.durationMs,54000);a.equal(observed.initialRooms,25);
 const windows=observed.coverage.slice(0,1),win={completed:windows.reduce((n,w)=>n+w.completed,0)};
 a.ok(windows.every(w=>w.samples>0&&w.completed>0&&w.inFlight===0&&w.failed===0&&w.minUnplannedOpenSockets===100));
 a.equal(observed.reconnects,1);a.equal(observed.skips,1);
 a.ok(observed.finishes>0);a.ok(observed.rematches>0);
 const q=async(sql)=>(await op.query(sql)).rows;
 const [proof]=await q(`SELECT
   (SELECT count(*)::int FROM lg_p5p_game.rooms WHERE status='finished') finished,
   (SELECT count(*)::int FROM lg_p5p_game.turn_receipts WHERE event_type='roll') rolls,
   (SELECT count(*)::int FROM lg_p5p_game.turn_receipts) receipts,
   (SELECT coalesce(sum(revision),0)::int FROM lg_p5p_game.rooms) revisions,
   (SELECT count(*)::int FROM lg_p5p_game.score_events WHERE kind='win' AND points=10) wins,
   (SELECT used FROM lg_p5p_scope.receipt_budget) budget_used`);
 a.deepEqual([proof.finished,proof.wins,proof.rolls,proof.revisions,proof.budget_used],
 [observed.finishes,observed.finishes,win.completed,proof.receipts,proof.receipts]);
 for(const {c} of children)c.kill('SIGTERM');
 for(const {end} of children)a.deepEqual(await within(end,3800,'worker shutdown'),[0,null]);
 await op.query(render(catalog,'retire').sql);
 await op.query(render(catalog,'drop').sql);
 const [zero]=await q("SELECT (SELECT count(*)::int FROM pg_namespace WHERE nspname LIKE 'lg_p5p_%') schemas,(SELECT count(*)::int FROM pg_roles WHERE rolname LIKE 'lg_p5p_%') roles,(SELECT count(*)::int FROM pg_stat_activity WHERE usename LIKE 'lg_p5p_%') sessions");
 a.deepEqual(zero,{schemas:0,roles:0,sessions:0});
 t.diagnostic('SOAK_TURNOVER_PROOF '+JSON.stringify({listeners:2,runnerWallShiftMs:-500,skips:observed.skips,reconnects:observed.reconnects,durationMs:observed.durationMs,finishes:observed.finishes,rematches:observed.rematches,allReadyMs:observed.allReadyMs,attempts:observed.attempts,windows,latency:observed.latency.windows.slice(0,1),durable:proof,zero}));
});
