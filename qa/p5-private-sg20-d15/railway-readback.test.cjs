'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inventory,deploymentObservation}=require('./railway-readback.cjs');
const {pin}=require('./retirement-review.cjs');
const snap=require('./STAGING_READ_ONLY.json');
const cloned=()=>structuredClone(snap);
test('observed baseline separates desired replicas from live count and route',()=>{
 const v=inventory(snap);
 assert.equal(v.environmentName,'staging');
 assert.equal(v.pendingWork,0);
 assert.equal(v.publicRoutes,1);
 assert.deepEqual(v.services.map(x=>[x.desiredReplicas,x.running]),[[2,1]]);
 const s=v.services[0].id,d=v.activeDeployments[0];
 assert.deepEqual(deploymentObservation(snap,s,d,snap.deployments),
  {id:d,project:v.project,environment:v.environment,service:s,status:'SUCCESS',runningReplicas:1,activeExact:true});
 assert.throws(()=>pin({...v,run:'9ad3902d-0000-4000-8000-000000000001',dbRef:'tpwmcozkzlvolehozzri'}));
});
test('missing domain list or partial environment fails closed',()=>{
 for(const change of [x=>x.domains=[],x=>x.runtime.summary.totalServices=2,x=>delete x.domains[0].customDomains]){
  const x=cloned();change(x); assert.throws(()=>inventory(x));
 }
});
test('not listed is not REMOVED, and overlapping replicas cannot be attributed',()=>{
 const x=cloned(),s=x.description.services[0],d=s.latestDeployment.id;
 assert.throws(()=>deploymentObservation(x,s.id,d,[]));
 x.runtime.services[0].activeDeployments.push({id:'other'});
 assert.equal(deploymentObservation(x,s.id,d,x.deployments).runningReplicas,null);
});
test('exact removed row plus offline no-active status proves zero for that target',()=>{
 const x=cloned(),s=x.description.services[0],d=s.latestDeployment.id;
 const v=x.runtime.services[0];v.state='offline';delete v.replicaStatus;v.activeDeployments=[];
 const item=x.deployments.find(y=>y.id===d);item.status='REMOVED';
 const read=deploymentObservation(x,s.id,d,x.deployments);
 assert.equal(read.runningReplicas,0);assert.equal(read.status,'REMOVED');assert.equal(read.activeExact,false);
});
test('TCP proxies count as public routes and unknown proxy status fails closed',()=>{
 const x=cloned();x.serviceStatus[0].tcpProxies=[{present:true}];
 assert.equal(inventory(x).publicRoutes,2);
 x.serviceStatus[0].tcpProxies=null;assert.throws(()=>inventory(x));
});
test('real private smoke final state proves the exact deployment is removed',()=>{
 const x=require('./SMOKE_REMOVED_READ_ONLY.json');
 const v=inventory(x),d=x.deployments[0];
 assert.equal(v.environmentName,'qa-stop-2585f7b4');
 assert.deepEqual([v.publicRoutes,v.pendingWork,v.activeDeployments.length],[0,0,0]);
 assert.deepEqual(deploymentObservation(x,d.serviceId,d.id,x.deployments),
  {id:'69fc8e8f-3507-4ff7-a28e-93fa59dcc60f',project:v.project,environment:v.environment,
   service:d.serviceId,status:'REMOVED',runningReplicas:0,activeExact:false});
});
