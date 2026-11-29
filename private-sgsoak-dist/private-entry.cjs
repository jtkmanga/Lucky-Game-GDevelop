'use strict';
const path=require('node:path');
const {manifest,platform,tickets}=require('./private-qa-contract.cjs');
const {verifyManagedStartup}=require('./managed-startup-probe.cjs');
const {plan}=require('./pooler-preflight.cjs');
// Bundle-only entry: original gameplay start is disabled in the QA package.
async function launch(env=process.env){
 const source=JSON.parse(env.LUCKY_SGSOAK_MANIFEST||'null');
 const m=manifest(source),side=env.LUCKY_SGSOAK_SIDE;
 platform(m,side,env);
 const auth=tickets(m,env.LUCKY_SGSOAK_KEY);
 const compiled=require('./compiled-run.json');
 if(compiled.run!==m.run||compiled.role!==m.role||compiled.runtimeBase!==source.runtimeBase)
  throw Error('SGSOAK_COMPILED_SCOPE_REJECTED');
 if(side==='runner'){
  if(env.LUCKY_SGSOAK_WRITER_DSN!==undefined||env.LUCKY_SGSOAK_CA!==undefined)throw Error('SGSOAK_RUNNER_HAS_WRITER_ACCESS');
  return require('./private-runner.cjs').runSoak(m,auth);
 }
 const dsn=env.LUCKY_SGSOAK_WRITER_DSN,caPem=env.LUCKY_SGSOAK_CA;
 const connection=plan({dsn,role:m.role,caPem});
 const base=path.join(__dirname,'backend');
 const pg=require('pg');
 await verifyManagedStartup({manifest:source,dsn,caPem,Client:pg.Client});
 if(Date.now()>=m.intake)throw Error('SGSOAK_WINDOW_CLOSED');
 const db=require(path.join(base,'supabase/pg-tls-config.cjs'));
 db.poolConnectionOptions=()=>({...connection.params,max:3,application_name:'lucky-sgsoak-'+side});
 const r=path.join(base,'railway');
 require(path.join(r,'shared-free-queue.cjs')).enableSharedQueue=()=>true;
 require(path.join(r,'remote-room-feed.cjs')).enableRoomFeed=()=>true;
 require(path.join(r,'roll-mailbox.cjs')).enableRollMailbox=()=>true;
 const hook=require('./private-runtime-context.cjs');
 hook.arm({m,side,auth,dsn});
 require(path.join(r,'secure-server.cjs'));
 if(side==='a'){
  // One dedicated bounded reader, never on the traffic runner.
  const monitorPool=new pg.Pool({...connection.params,max:1,connectionTimeoutMillis:1000,
   statement_timeout:1300,query_timeout:1800,application_name:'lucky-sgsoak-health'});
  monitorPool.on('error',()=>{});
  const monitor=require('./soak-db-heartbeat.cjs').heartbeat({pool:monitorPool,run:m.run,intake:m.intake});
  process.once('SIGTERM',()=>{monitor.close();void monitorPool.end().catch(()=>{});});
 }
}
if(require.main===module)launch().then(x=>{if(x)console.log('SGSOAK_RUNNER_RESULT '+JSON.stringify(x));})
 .catch(()=>{console.error('SGSOAK_PRIVATE_START_OR_RUN_REFUSED');process.exitCode=1;});
module.exports={launch};
