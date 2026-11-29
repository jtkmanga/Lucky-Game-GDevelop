'use strict';
const path=require('node:path');
const {manifest,platform,tickets}=require('./private-qa-contract.cjs');
const {verifyManagedStartup}=require('./managed-startup-probe.cjs');
const {plan}=require('./pooler-preflight.cjs');
// Bundle-only entry: original gameplay start is disabled in the QA package.
async function launch(env=process.env){
 const source=JSON.parse(env.LUCKY_SG100_MANIFEST||'null');
 const m=manifest(source),side=env.LUCKY_SG100_SIDE;
 platform(m,side,env);
 const auth=tickets(m,env.LUCKY_SG100_KEY);
 const compiled=require('./compiled-run.json');
 if(compiled.run!==m.run||compiled.role!==m.role||compiled.runtimeBase!==source.runtimeBase)
  throw Error('SG100_COMPILED_SCOPE_REJECTED');
 if(side==='runner'){
  if(env.LUCKY_SG100_WRITER_DSN!==undefined||env.LUCKY_SG100_CA!==undefined)throw Error('SG100_RUNNER_HAS_WRITER_ACCESS');
  return require('./private-runner.cjs').runHundred(m,auth);
 }
 const dsn=env.LUCKY_SG100_WRITER_DSN,caPem=env.LUCKY_SG100_CA;
 const connection=plan({dsn,role:m.role,caPem});
 const base=path.join(__dirname,'backend');
 const pg=require('pg');
 await verifyManagedStartup({manifest:source,dsn,caPem,Client:pg.Client});
 if(Date.now()>=m.intake)throw Error('SG100_WINDOW_CLOSED');
 const db=require(path.join(base,'supabase/pg-tls-config.cjs'));
 db.poolConnectionOptions=()=>({...connection.params,max:3,application_name:'lucky-sg100-'+side});
 const r=path.join(base,'railway');
 require(path.join(r,'shared-free-queue.cjs')).enableSharedQueue=()=>true;
 require(path.join(r,'remote-room-feed.cjs')).enableRoomFeed=()=>true;
 require(path.join(r,'roll-mailbox.cjs')).enableRollMailbox=()=>true;
 const hook=require('./private-runtime-context.cjs');
 hook.arm({m,side,auth,dsn});
 require(path.join(r,'secure-server.cjs'));
}
if(require.main===module)launch().then(x=>{if(x)console.log('SG100_RUNNER_RESULT '+JSON.stringify(x));})
 .catch(()=>{console.error('SG100_PRIVATE_START_OR_RUN_REFUSED');process.exitCode=1;});
module.exports={launch};
