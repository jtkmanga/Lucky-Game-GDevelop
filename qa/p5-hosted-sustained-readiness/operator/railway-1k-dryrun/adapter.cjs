'use strict';
// Deliberately read-only. No fetch client, credential, stop or deploy action.
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SHA=/^[a-f0-9]{40}$/;
const keys=['a','b','c','d','e','runner'];
const singapore='asia-southeast1-eqsg3a';
function boundTarget(plan,protectedIds){
 if(!plan||!UUID.test(plan.project??'')||!UUID.test(plan.environment??'')||!UUID.test(plan.run??'')||
  !SHA.test(plan.releaseSha??'')||plan.environmentName!=='qa-1k-'+plan.run.slice(0,8)||
  !Array.isArray(plan.items)||plan.items.length!==6||
  plan.items.map(x=>x.side).sort().join(',')!==keys.join(',')||
  plan.items.some(x=>!UUID.test(x.service??'')||!UUID.test(x.deployment??'')||
    x.environment!==plan.environment||protectedIds.has(x.service)||protectedIds.has(x.deployment))||
  new Set(plan.items.map(x=>x.service)).size!==6||new Set(plan.items.map(x=>x.deployment)).size!==6||
  protectedIds.has(plan.environment))throw Error('READ_ONLY_TARGET_REFUSED');
}
function matchExact(row,item,plan){
 return Boolean(row&&row.id===item.deployment&&row.serviceId===item.service&&row.environmentId===plan.environment&&
  row.meta?.commitHash===plan.releaseSha&&Array.isArray(row.regions)&&row.regions.length===1&&row.regions[0]===singapore&&
  row.url===null&&typeof row.status==='string');
}
async function inspect({plan,getStatus,listDeployments,protectedIds=[]}){
 const deny=new Set(protectedIds);
 boundTarget(plan,deny);
 const status=await getStatus({projectId:plan.project,environmentId:plan.environment});
 if(status?.project?.id!==plan.project||status?.environment?.id!==plan.environment||
  status?.environment?.name!==plan.environmentName||!Array.isArray(status.services)||
  status.services.length!==6||status.environment.stagedChanges!==null||!Array.isArray(status.pendingWork)||status.pendingWork.length)
  throw Error('ENVIRONMENT_READBACK_REFUSED');
 const rows=await Promise.all(plan.items.map(async x=>{
  const [s]=status.services.filter(y=>y.id===x.service);
  if(!s||s.latestDeployment?.id!==x.deployment||s.latestDeployment?.url!==null||s.volumes?.length!==0||
    s.cronSchedule!==null||s.numReplicas!==1)throw Error('SERVICE_READBACK_REFUSED');
  const result=await listDeployments({projectId:plan.project,environmentId:plan.environment,serviceId:x.service,limit:8});
  const row=result?.deployments?.filter(y=>y.id===x.deployment);
  if(row?.length!==1||!matchExact(row[0],x,plan)||row[0].status!==s.latestDeployment.status)
   throw Error('DEPLOYMENT_READBACK_REFUSED');
  return {service:x.service,deployment:x.deployment,environment:x.environment,status:row[0].status};
 }));
 return Object.freeze({status:'DRY_RUN_ONLY',rows,wouldStop:rows.filter(x=>x.status!=='REMOVED').map(x=>x.deployment),mutations:0});
}
function protectedReadback(status,list){
 const lid=status?.services?.[0]?.latestDeployment?.id;
 const service=status?.services?.[0]?.id;
 const env=status?.environment?.id;
 const exact=list?.deployments?.find(x=>x.id===lid&&x.serviceId===service&&x.environmentId===env);
 return {protectedExistingStageObserved:Boolean(status?.environment?.name==='staging'&&exact&&exact.status==='SUCCESS'),
  protectedIds:[env,service,lid].filter(Boolean),existingStageStatus:exact?.status??'UNKNOWN'};
}
function quota(raw){
 const valid=typeof raw?.uncachedUsedGb==='number'&&Number.isFinite(raw.uncachedUsedGb)&&raw.uncachedUsedGb>=0&&
  typeof raw?.uncachedCapGb==='number'&&Number.isFinite(raw.uncachedCapGb)&&raw.uncachedCapGb>0;
 const remainingGb=valid?Math.max(0,raw.uncachedCapGb-raw.uncachedUsedGb):null;
 return {status:remainingGb===null||remainingGb<1?'HOLD':'PASS_EGRESS_ONLY',remainingGb};
}
module.exports={inspect,protectedReadback,quota};
