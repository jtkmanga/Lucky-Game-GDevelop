'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {retire,pin,GQL}=require('./retirement-review.cjs');
const id=i=>'9ad3902d-0000-4000-8000-'+String(i).padStart(12,'0');
function fixture(){
 const run=id(1),p={run,project:id(2),environment:id(3),environmentName:'qa-sg20-9ad3902d',
  dbRef:'tpwmcozkzlvolehozzri',role:'lg_p5p_'+run.replaceAll('-','').slice(0,24),
  deployments:['a','b','runner'].map((kind,i)=>({id:id(10+i),service:id(20+i),kind}))};
 const calls=[],states=Object.fromEntries(p.deployments.map(x=>[x.id,'SUCCESS']));
 const io={
  async readDeployment(plan,d){const status=states[d.id];return {project:plan.project,
   environment:plan.environment,service:d.service,id:d.id,status,runningReplicas:status==='REMOVED'?0:1,activeExact:status!=='REMOVED'};},
  async changeDeployment(plan,d,op){calls.push([d.id,op]);states[d.id]='REMOVED';},
  async retireWriter(){calls.push(['db','retire']);},
  async readWriter(){return {run,dbRef:p.dbRef,role:p.role,loginAllowed:false,writerSessions:0,
   scopedArtifacts:0,legacyUntouched:true};},
  async readEnvironment(){return {project:p.project,environment:p.environment,environmentName:p.environmentName,
   activeDeployments:Object.keys(states).filter(x=>states[x]!=='REMOVED'),
   pendingWork:0,publicRoutes:0,baselineUnchanged:true};},
 };
 return {p,io,calls,states};
}
const opts={rounds:4,pollMs:0,callTimeoutMs:25};
test('cancel building and remove running by exact IDs; require all readbacks',async()=>{
 const {p,io,calls,states}=fixture();states[p.deployments[0].id]='BUILDING';
 const r=await retire(p,io,opts);assert.equal(r.complete,true);
 assert.deepEqual(calls.filter(x=>x[0]!=='db').sort(),[
  [p.deployments[0].id,'deploymentCancel'],[p.deployments[1].id,'deploymentRemove'],
  [p.deployments[2].id,'deploymentRemove'],
 ]);
 assert.ok(!Object.values(GQL).join('').includes('serviceDelete'));
});
test('refuse baseline environment or baseline service before I/O',async()=>{
 for(const change of [
  p=>p.environment='e0202327-924e-4913-9a3b-6c4493b2c31b',
  p=>p.deployments[0].service='b78b5c66-746f-4d4d-b6e0-263e9b180da0',
  p=>p.deployments[1].id='acdfb803-64a3-42b9-8287-c52ebd640a55',
  p=>p.dbRef='llbkxnazkliskzcureec',
  p=>p.deployments[2].id=p.deployments[0].id,
  p=>p.role='lucky_game_server_login',
 ]){
  const {p,io,calls}=fixture();change(p);
  await assert.rejects(retire(p,io,opts));assert.equal(calls.length,0);
 }
});
test('snapshot is immutable even if caller later modifies input',()=>{
 const {p}=fixture(),snapshot=pin(p);
 p.deployments[0].id=id(777);
 assert.notEqual(snapshot.deployments[0].id,p.deployments[0].id);
 assert.ok(Object.isFrozen(snapshot.deployments[0]));
});
test('membership mismatch never mutates that ID but DB retirement still executes',async()=>{
 const {p,io,calls}=fixture(),read=io.readDeployment;
 io.readDeployment=async(...a)=>({...await read(...a),environment:a[1].kind==='a'?id(999):a[0].environment});
 const r=await retire(p,io,opts);assert.equal(r.complete,false);
 assert.equal(r.deployment[0].code,'IDENTITY_MISMATCH');
 assert.ok(!calls.some(x=>x[0]===p.deployments[0].id));assert.ok(calls.some(x=>x[0]==='db'));
});
test('timeouts do not replay writes; late exact readback proves outcome',async()=>{
 const {p,io,calls}=fixture(),change=io.changeDeployment;
 io.changeDeployment=async(...a)=>{await change(...a);throw Error('response lost');};
 const r=await retire(p,io,opts);assert.equal(r.complete,true);
 assert.equal(calls.filter(x=>x[0]!=='db').length,3);
});
test('Railway inaccessible does not delay independent DB retirement',async()=>{
 const {p,io,calls}=fixture();
 io.readDeployment=(_p,_d,signal)=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('aborted'))));
 const r=await retire(p,io,opts);assert.equal(r.complete,false);
 assert.deepEqual(calls,[['db','retire']]);assert.equal(r.writer.retired,true);
});
test('DB failure does not block removing Railway deployments',async()=>{
 const {p,io,calls}=fixture();
 io.retireWriter=()=>{throw Error('unavailable');};io.readWriter=io.retireWriter;
 const r=await retire(p,io,opts);assert.equal(r.complete,false);
 assert.equal(r.writer.retired,false);assert.equal(calls.length,3);
 assert.ok(r.deployment.every(d=>d.removed));
});
test('REMOVED without zero replicas is not terminal evidence',async()=>{
 const {p,io}=fixture(),read=io.readDeployment;
 io.readDeployment=async(...a)=>({...await read(...a),runningReplicas:1});
 assert.equal((await retire(p,io,opts)).complete,false);
});
test('never guesses mutation for transitional or unknown deployment status',async()=>{
 for(const status of ['DEPLOYING','UNRECOGNIZED']){
  const {p,io,states,calls}=fixture();states[p.deployments[0].id]=status;
  const r=await retire(p,io,opts);assert.equal(r.complete,false);
  assert.ok(!calls.some(x=>x[0]===p.deployments[0].id));
 }
});
test('additional active deployment or public route stops confirmation, never broadens target',async()=>{
 const {p,io,calls}=fixture(),read=io.readEnvironment;
 io.readEnvironment=async(...a)=>({...await read(...a),activeDeployments:[id(555)],publicRoutes:1});
 const r=await retire(p,io,opts);assert.equal(r.complete,false);
 assert.ok(!calls.some(x=>x[0]===id(555)));
});
test('retirement response is not proof on DB; readback must match exact run and zero counts',async()=>{
 const {p,io}=fixture(),read=io.readWriter;
 io.readWriter=async()=>({...await read(),writerSessions:1});
 assert.equal((await retire(p,io,opts)).writer.retired,false);
 io.readWriter=async()=>({...await read(),run:id(999)});
 assert.equal((await retire(p,io,opts)).writer.retired,false);
});
test('budget deadline stops polling even if retry count is high',async()=>{
 const {p,io,calls}=fixture();let reads=0;
 io.readDeployment=(_,__,signal)=>new Promise((_,reject)=>{
  reads++;signal.addEventListener('abort',()=>reject(Error('aborted')));
 });
 const r=await retire(p,io,{rounds:80,pollMs:3,callTimeoutMs:12,windowMs:30});
 assert.equal(r.complete,false);assert.ok(reads<20);
 assert.deepEqual(calls,[['db','retire']]);
});
