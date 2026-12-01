'use strict';
const path=require('node:path');
const {manifest,platform,tickets}=require('./envelope.cjs');
const {verifyManagedStartup}=require('./managed-startup-probe.cjs');
const {plan}=require('./pooler-preflight.cjs');
const {createGuard,attachPgMeter}=require('./guard.cjs');
async function launch(env=process.env){
 const source=JSON.parse(env.LUCKY_1K_MANIFEST??'null');
 const m=manifest(source,require('./compiled-run.json')),side=env.LUCKY_1K_SIDE;
 platform(m,side,env);
 const auth=tickets(m,env.LUCKY_1K_KEY);
 if(side==='runner'){
  if(env.LUCKY_1K_WRITER_DSN!==undefined||env.LUCKY_1K_CA!==undefined)throw Error('PILOT_RUNNER_WRITER_REFUSED');
  return require('./pilot-runner.cjs').run(m,auth);
 }
 const dsn=env.LUCKY_1K_WRITER_DSN,caPem=env.LUCKY_1K_CA;
 const connection=plan({dsn,role:m.role,caPem});
 const base=path.join(__dirname,'backend');
 const pg=require('pg'), read=attachPgMeter(pg.Pool,pg.Client);
 let serverArmed=false;
 const guard=createGuard({expiresAt:m.intake,onStop(reason){
  console.error('PILOT_STOP '+reason);
  if(serverArmed)process.kill(process.pid,'SIGTERM');
 }});
 const timer=setInterval(()=>guard.check(read()),200);
 timer.unref();
 try{
  await verifyManagedStartup({manifest:source,dsn,caPem,Client:pg.Client});
  const measured=read();
  if(measured.down<=0||measured.up<=0)throw Error('PILOT_METER_UNVERIFIED');
  if(!guard.check(measured))throw Error('PILOT_CUTOFF_BEFORE_LISTEN');
  const db=require(path.join(base,'supabase/pg-tls-config.cjs'));
  db.poolConnectionOptions=()=>({...connection.params,max:2,application_name:'lucky-1k-'+side});
  const r=path.join(base,'railway');
  require(path.join(r,'shared-free-queue.cjs')).enableSharedQueue=()=>true;
  require(path.join(r,'remote-room-feed.cjs')).enableRoomFeed=()=>true;
  require(path.join(r,'roll-mailbox.cjs')).enableRollMailbox=()=>true;
  require('./private-runtime-context.cjs').arm({m,side,auth,dsn,guard});
  require(path.join(r,'secure-server.cjs'));serverArmed=true;
 }catch(e){clearInterval(timer);throw e;}
}
if(require.main===module)launch().then(result=>{if(result)console.log('PILOT_RESULT '+JSON.stringify(result));})
 .catch(e=>{console.error('PILOT_START_OR_RUN_REFUSED '+(/^[A-Z_]+$/.test(e?.message??'')?e.message:'FAILED'));process.exitCode=1;});
module.exports={launch};
