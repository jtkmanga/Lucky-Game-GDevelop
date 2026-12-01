'use strict';
const {randomUUID}=require('node:crypto'),{test}=require('node:test'),a=require('node:assert/strict');
const {inspect,protectedReadback,quota}=require('./adapter.cjs');
function fixture(){
 const run=randomUUID(),environment=randomUUID(),project=randomUUID(),releaseSha='a'.repeat(40);
 const plan={run,environment,project,releaseSha,environmentName:'qa-1k-'+run.slice(0,8),
  items:['a','b','c','d','e','runner'].map(side=>({side,environment,service:randomUUID(),deployment:randomUUID()}))};
 const services=plan.items.map(x=>({id:x.service,numReplicas:1,cronSchedule:null,volumes:[],latestDeployment:{id:x.deployment,url:null,status:'SUCCESS'}}));
 const getStatus=async()=>({project:{id:project},environment:{id:environment,name:plan.environmentName,stagedChanges:null},pendingWork:[],services});
 const listDeployments=async ({serviceId})=>{
  const x=plan.items.find(y=>y.service===serviceId);
  return {deployments:[{id:x.deployment,serviceId:x.service,environmentId:environment,url:null,status:'SUCCESS',meta:{commitHash:releaseSha},regions:['asia-southeast1-eqsg3a']}]};
 };
 return {plan,getStatus,listDeployments,services};
}
test('exact six identities produce a would-stop list but never call mutations',async()=>{
 const x=fixture();let called=0;
 const o=await inspect({...x,stop(){called++;}});
 a.equal(o.status,'DRY_RUN_ONLY');a.equal(o.rows.length,6);a.deepEqual(o.wouldStop,x.plan.items.map(x=>x.deployment));a.equal(o.mutations,0);a.equal(called,0);
});
test('protected staging, duplicates or wrong run label refuse before provider call',async()=>{
 const x=fixture();let reads=0;
 const read=async()=>{reads++;};
 await a.rejects(inspect({...x,getStatus:read,protectedIds:[x.plan.environment]}),/TARGET_REFUSED/);
 await a.rejects(inspect({...x,getStatus:read,plan:{...x.plan,environmentName:'staging'}}),/TARGET_REFUSED/);
 await a.rejects(inspect({...x,getStatus:read,plan:{...x.plan,items:Array(6).fill(x.plan.items[0])}}),/TARGET_REFUSED/);
 a.equal(reads,0);
});
test('new latest deployment, unknown replica count and public URL all fail closed',async()=>{
 for(const patch of [{numReplicas:null},{latestDeployment:{id:randomUUID(),url:null,status:'SUCCESS'}},
  {latestDeployment:{url:'https://example.org',status:'SUCCESS'}}]){
  const x=fixture();Object.assign(x.services[0],patch);await a.rejects(inspect(x),/SERVICE_READBACK_REFUSED/);
 }
});
test('wrong SHA, missing exact row, and wrong region are not stop candidates',async()=>{
 for(const kind of ['sha','missing','region']){
  const x=fixture(),read=x.listDeployments;
  x.listDeployments=async p=>{const rows=await read(p);const q=rows.deployments[0];
   if(kind==='sha')q.meta.commitHash='b'.repeat(40);if(kind==='region')q.regions=['iad'];if(kind==='missing')rows.deployments=[];return rows;};
  await a.rejects(inspect(x),/DEPLOYMENT_READBACK_REFUSED/);
 }
});
test('pending provider patch refuses, while protected staging read is permitted as negative evidence',async()=>{
 const x=fixture(),a1=await x.getStatus(),rows=await x.listDeployments({serviceId:x.services[0].id});
 await a.rejects(inspect({...x,getStatus:async()=>({...a1,pendingWork:[{}]})}),/ENVIRONMENT_READBACK_REFUSED/);
 a.equal(protectedReadback({...a1,environment:{...a1.environment,name:'staging'}},rows).protectedExistingStageObserved,true);
});
test('egress quota holds exceedance and unknown values; headroom pass is not deployment approval',()=>{
 a.deepEqual(quota({uncachedUsedGb:8.676,uncachedCapGb:5}),{status:'HOLD',remainingGb:0});
 a.deepEqual(quota({uncachedUsedGb:'3',uncachedCapGb:5}),{status:'HOLD',remainingGb:null});
 a.deepEqual(quota({uncachedUsedGb:4,uncachedCapGb:5}),{status:'PASS_EGRESS_ONLY',remainingGb:1});
});
