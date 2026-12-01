'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {manifest,platform,tickets}=require('./preview/runtime/envelope.cjs');
const {createGuard,caps}=require('./guard.cjs'),{stopExact}=require('./stop-exact.cjs');
const compiled=require('./preview/runtime/compiled-run.json');
function values(){
 const t=Date.now(),run=compiled.run, suffix=run.slice(0,8);
 const services=Object.fromEntries([...('abcde'),'runner'].map(k=>[k,randomUUID()]));
 const urls=Object.fromEntries([...'abcde'].map(k=>[k,'ws://qa-1k-'+k+'-'+suffix+'.railway.internal:8080/ws']));
 return {run,runtimeBase:compiled.runtimeBase,releaseSha:'a'.repeat(40),environment:randomUUID(),
  project:'5d695e45-30fe-4b08-b0d0-0b0d250937eb',environmentName:'qa-1k-'+suffix,region:'asia-southeast1-eqsg3a',
  armedAt:t-1000,intake:t+360000,expiry:t+365000,shutdownBy:t+600000,timer:1200,
  maxRooms:250,maxSockets:1000,maxLifetimeRooms:500,maxReceipts:12000,
  services,urls,ref:'tpwmcozkzlvolehozzri',roster:Array.from({length:1000},()=>randomUUID())};
}
test('plan requires five exact private routes and rejects scope drift',()=>{
 const x=values();a.equal(manifest(x,compiled).roster.length,1000);
 a.throws(()=>manifest({...x,maxReceipts:12001},compiled),/MANIFEST_REFUSED/);
 a.throws(()=>manifest({...x,urls:{...x.urls,a:'ws://127.0.0.1:8080/ws'}},compiled),/TARGET_REFUSED/);
 a.throws(()=>manifest({...x,shutdownBy:x.armedAt+900001},compiled),/MANIFEST_REFUSED/);
});
test('platform refuses public exposure, incorrect SHA, or different service/environment',()=>{
 const x=values(),m=manifest(x,compiled);
 const e={LUCKY_1K_ARM:'private-owner-approved',RAILWAY_PROJECT_ID:x.project,RAILWAY_ENVIRONMENT_ID:x.environment,
  RAILWAY_ENVIRONMENT_NAME:x.environmentName,RAILWAY_SERVICE_ID:x.services.a,RAILWAY_DEPLOYMENT_ID:randomUUID(),
  RAILWAY_REPLICA_REGION:x.region,RAILWAY_GIT_COMMIT_SHA:x.releaseSha,PORT:'8080',
  RAILWAY_PRIVATE_DOMAIN:new URL(x.urls.a).hostname};
 a.doesNotThrow(()=>platform(m,'a',e));
 for(const patch of [{RAILWAY_PUBLIC_DOMAIN:''},{RAILWAY_GIT_COMMIT_SHA:'b'.repeat(40)},{RAILWAY_SERVICE_ID:x.services.b},
  {RAILWAY_ENVIRONMENT_ID:randomUUID()},{RAILWAY_PRIVATE_DOMAIN:'example.com'}])a.throws(()=>platform(m,'a',{...e,...patch}),/PLATFORM_REFUSED/);
});
test('private admission binds synthetic identity to side and exact room on resume',()=>{
 const m=manifest(values(),compiled),t=tickets(m,'e'.repeat(64)),u=m.roster[0],rid=randomUUID();
 const good={type:'join',mode:'free',resumeRoomId:rid,accessToken:t.issue(u,'e',rid)};
 a.deepEqual(t.identify(good,'e'),{uid:u});
 a.throws(()=>t.identify(good,'d'),/TICKET_REFUSED/);
 a.throws(()=>t.identify({...good,resumeRoomId:randomUUID()},'e'),/TICKET_REFUSED/);
});
test('monotonic stop preserves cutoff even if wall clock moves backward',()=>{
 let t=1000,h=0;const why=[];
 const g=createGuard({expiresAt:3000,onStop:x=>why.push(x),wall:()=>t,mono:()=>h});
 a.equal(g.check({down:0,up:0}),true);t=500;h=2000;
 a.equal(g.check({down:30,up:80}),false);a.equal(g.check({down:30,up:80}),false);
 a.deepEqual(why,['DEADLINE']);
});
test('threshold, corrupt/absent and decreasing counters stop once',()=>{
 for(const [prior,after,want] of [
  [{down:1,up:0},{down:caps.down,up:1},'TRAFFIC_LIMIT'],
  [{down:1,up:0},{down:1,up:caps.up},'TRAFFIC_LIMIT'],
  [{down:1,up:1},undefined,'TRAFFIC_SAMPLE_INVALID'],
  [{down:2,up:3},{down:1,up:3},'TRAFFIC_SAMPLE_INVALID']]){
  const why=[];const g=createGuard({expiresAt:2000,onStop:x=>why.push(x),wall:()=>1000,mono:()=>0});
  a.ok(g.check(prior));a.equal(g.check(after),false);a.equal(g.check({down:0,up:0}),false);a.deepEqual(why,[want]);
 }
});
function target(){return {environment:'qa-only',items:Array.from({length:6},(_,i)=>({service:'s'+i,deployment:'d'+i,environment:'qa-only'}))};}
test('exact stop refuses drift before any mutation and rejects duplicate targets',async()=>{
 const x=target();let calls=0;
 const bad={target:x,stop:()=>{calls++},nap:async()=>{},read:async v=>({...v,environment:v.service==='s2'?'production':v.environment,status:'RUNNING'})};
 await a.rejects(stopExact(bad),/IDENTITY_MISMATCH/);a.equal(calls,0);
 await a.rejects(stopExact({...bad,target:{...x,items:Array(6).fill(x.items[0])}}),/STOP_PLAN_REFUSED/);
});
test('exact stop only succeeds after two confirmed full removal reads and no wrong target',async()=>{
 const x=target(),calls=[],seen={};
 const read=async v=>({...v,status:(seen[v.service]=(seen[v.service]??0)+1)===1?'RUNNING':'REMOVED'});
 a.equal(await stopExact({target:x,read,stop:async v=>calls.push(v.deployment),nap:async()=>{}}),true);
 a.deepEqual(calls,x.items.map(v=>v.deployment));a.ok(Object.values(seen).every(v=>v===3));
});
test('missing or persistently unknown readback does not confirm stop',async()=>{
 const x=target(),calls={};let n=0;
 a.equal(await stopExact({target:x,maxPolls:3,nap:async()=>{},stop:async()=>{},read:async v=>{
  calls[v.service]=(calls[v.service]??0)+1;
  return {...v,status:calls[v.service]===1?'RUNNING':v.service==='s3'?'STOPPING':'REMOVED'};
 }}),false);
});
test('compiled render checks exact staging run, roster, limits and expiry before writing any SQL',()=>{
 const x=values(),{render}=require('./preview/catalog/render-catalog.cjs');
 const k={run:x.run,ref:x.ref,db:'postgres',uids:x.roster,intake:x.intake,expiry:x.intake+5000};
 const out=render(k,'prepare');
 a.equal(out.role,compiled.role);a.match(out.sql,/used<12000/);a.match(out.sql,/generate_series\(1,500\)/);a.ok(!/@[A-Z]+@/.test(out.sql));
 a.throws(()=>render({...k,db:'other'},'prepare'));a.throws(()=>render({...k,run:randomUUID()},'prepare'));
 a.throws(()=>render({...k,expiry:k.intake+1},'prepare'));
});
test('external stop refuses never-resolving first read and aborts the adapter',async()=>{
 const x=target();let aborted=false,stops=0;
 await a.rejects(stopExact({target:x,callMs:15,read:async(v,signal)=>{
  if(v.service==='s3')return new Promise(()=>signal.addEventListener('abort',()=>{aborted=true;}));
  return {...v,status:'RUNNING'};
 },stop:async()=>{stops++;},nap:async()=>{}}),/ADAPTER_TIMEOUT/);
 a.equal(aborted,true);a.equal(stops,0);
});
test('PG meter counts connected sockets once and preserves counters after close',()=>{
 const {EventEmitter}=require('node:events'),{attachPgMeter}=require('./guard.cjs');
 class Client extends EventEmitter{connect(){this.emit('connect');}}
 class Pool{connect(){}}
 const rd=attachPgMeter(Pool,Client),client=new Client(),stream={bytesRead:42,bytesWritten:5};
 a.deepEqual(rd(),{down:0,up:0});
 client.connection={stream};client.connect();client.connect();stream.bytesRead++;
 a.deepEqual(rd(),{down:43,up:5});
});
test('traffic limit shuts down a real disposable Node process once',async()=>{
 const {spawnSync}=require('node:child_process'),path=require('node:path');
 const p=spawnSync(process.execPath,['-e',`
  const {createGuard,caps}=require(${JSON.stringify(path.resolve(__dirname,'guard.cjs'))});
  process.once('SIGTERM',()=>{console.log('DRAIN');process.exit(0);});
  const g=createGuard({expiresAt:Date.now()+800,onStop:r=>{console.log(r);process.kill(process.pid,'SIGTERM');}});
  g.check({down:caps.down,up:0});g.check({down:caps.down,up:0});
  setTimeout(()=>process.exit(2),500);
 `],{encoding:'utf8',timeout:2000});
 a.equal(p.status,0);a.equal(p.stdout,'TRAFFIC_LIMIT\nDRAIN\n');
});
