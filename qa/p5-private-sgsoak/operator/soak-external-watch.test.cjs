'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {watcher,watchAndRemove}=require('./soak-external-watch.cjs'),{railwayIo}=require('./railway-soak-io.cjs');
const run=randomUUID(),base=1700000000000;
const signalLog=(prefix,p,at)=>({timestamp:new Date(at).toISOString(),message:prefix+' '+JSON.stringify({run,...p})});
const health=(seq,x={})=>({seq,rooms:25,roomsCreated:25,receipts:seq,revisionSum:seq,playableRooms:25,formingRooms:0,overdueRooms:0,maxOverdueMs:0,...x});
const wire=elapsedMs=>({elapsedMs,activeRooms:25,sockets:100,reconnects:0,skips:0});
const step=()=>watcher({run,armedAt:base,deadline:base+90000});
test('late room stops despite durable progress; repeated logs cannot inflate the streak',()=>{
 const w=step();
 for(let i=1;i<=3;i++){
  const now=base+1000*i,s={now,dbLogs:[signalLog('SGSOAK_DB_HEALTH',health(i,{overdueRooms:1,maxOverdueMs:2700}),now)],runnerLogs:[signalLog('SGSOAK_HEARTBEAT',wire(i*1000),now)]};
  a.equal(w(s),i===3?'STOP_OVERDUE_ROOM':'MONITOR');if(i<3)a.equal(w(s),'MONITOR');
 }
});
test('stop on quiet runner and missing DB; final marker is not automatically a pass',()=>{
 const now=base+50000,dbLogs=[signalLog('SGSOAK_DB_HEALTH',health(1),now)];
 a.equal(step()({now,dbLogs,runnerLogs:[]}),'STOP_NO_HEARTBEAT');
 a.equal(step()({now,dbLogs:[],runnerLogs:[]}),'STOP_MISSING_DB');
 a.equal(step()({now,dbLogs,runnerLogs:[signalLog('SGSOAK_RUNNER_RESULT',{durationMs:3600000},now)]}),'STOP_RESULT_OBSERVED');
});
function fixture(){
 const journal={project:randomUUID(),environment:randomUUID(),sha:'a'.repeat(40),slots:Object.fromEntries(['a','b','runner'].map(k=>[k,{service:randomUUID(),deployment:randomUUID()}]))};
 const map=Object.values(journal.slots).map(s=>({...s,status:'SUCCESS'})),actions=[];
 let drift=false,partial=false;
 const network=async(u,o)=>{
  a.equal(u,'https://backboard.railway.com/graphql/v2');
  const {query,variables:v}=JSON.parse(o.body);let data;
  if(query.includes('projectToken'))data={projectToken:{projectId:journal.project,environmentId:drift?randomUUID():journal.environment}};
  else if(query.includes('deployments(input'))data={deployments:{edges:map.filter(x=>x.service===v.input.serviceId).map(x=>({node:{id:x.deployment,status:x.status,meta:{commitHash:journal.sha}}})),pageInfo:{hasNextPage:partial}}};
  else if(query.includes('deploymentLogs'))data={deploymentLogs:v.deploymentId===journal.slots.runner.deployment?[signalLog('SGSOAK_RUNNER_RESULT',{durationMs:3600000},base+1000)]:[signalLog('SGSOAK_DB_HEALTH',health(1),base+1000)]};
  else if(query.includes('deploymentRemove')){map.find(x=>x.deployment===v.id).status='REMOVED';actions.push(v.id);data={deploymentRemove:true};}
  else throw Error('unexpected request');
  return {ok:true,json:async()=>({data})};
 };
 return {journal,actions,drift:()=>{drift=true;},partial:()=>{partial=true;},io:railwayIo('rlwy_proj_'+ 'X'.repeat(32),journal,network)};
}
test('actual adapter path reads scoped logs then confirms all removals twice',async()=>{
 const f=fixture();const r=await watchAndRemove({...f,run,now:()=>base+1500,armedAt:base,deadline:base+90000,
  pollMs:3,cleanupOptions:{windowMs:140,pollMs:5,requestMs:60}});
 a.equal(r.decision,'STOP_RESULT_OBSERVED');a.equal(r.cleanup.status,'VERIFIED_REMOVED');
 a.deepEqual(f.actions,Object.values(f.journal.slots).map(x=>x.deployment));a.equal(r.cleanup.reads,3);
});
test('incomplete list or different project token never writes',async()=>{
 for(const k of ['drift','partial']){
  const f=fixture();f[k]();const r=await watchAndRemove({...f,run,now:()=>base+1500,armedAt:base,
   deadline:base+90000,pollMs:3,cleanupOptions:{windowMs:40,pollMs:5,requestMs:15}});
  a.equal(r.decision,'STOP_PROVIDER_READBACK_UNAVAILABLE');a.equal(r.cleanup.status,'CLEANUP_UNCONFIRMED');a.deepEqual(f.actions,[]);
 }
});
