'use strict';
const {performance}=require('node:perf_hooks');

// Network-free supervisor core. The future provider binding must perform its
// own authorization and honor AbortSignal. This file cannot send requests.
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const BASELINE={
 environment:'e0202327-924e-4913-9a3b-6c4493b2c31b',
 service:'b78b5c66-746f-4d4d-b6e0-263e9b180da0',
 deployment:'acdfb803-64a3-42b9-8287-c52ebd640a55',
 dbRef:'tpwmcozkzlvolehozzri',
};
const CANCEL=new Set(['QUEUED','BUILDING']);
const REMOVE=new Set(['SUCCESS','SLEEPING']);
const TRANSITION=new Set(['INITIALIZING','WAITING','NEEDS_APPROVAL','DEPLOYING','REMOVING','FAILED','CRASHED','SKIPPED']);
function pin(input){
 if(!input||!UUID.test(input.run??'')||!UUID.test(input.project??'')||
    !UUID.test(input.environment??'')||input.environment===BASELINE.environment||
    !/^qa-sg20-[a-f0-9]{8}$/.test(input.environmentName??'')||
    input.environmentName!=='qa-sg20-'+input.run.slice(0,8)||
    input.dbRef!==BASELINE.dbRef||input.role!=='lg_p5p_'+input.run.replaceAll('-','').slice(0,24)||
    !Array.isArray(input.deployments)||input.deployments.length!==3)
  throw Error('INVALID_RETIREMENT_SCOPE');
 const deployments=input.deployments.map(d=>{
  if(!d||!UUID.test(d.service??'')||!UUID.test(d.id??'')||
     d.service===BASELINE.service||d.id===BASELINE.deployment||
     !['a','b','runner'].includes(d.kind))throw Error('INVALID_RETIREMENT_TARGET');
  return Object.freeze({service:d.service,id:d.id,kind:d.kind});
 });
 for(const key of ['service','id','kind'])if(new Set(deployments.map(d=>d[key])).size!==3)
  throw Error('DUPLICATE_RETIREMENT_TARGET');
 return Object.freeze({run:input.run,project:input.project,environment:input.environment,
  environmentName:input.environmentName,role:input.role,dbRef:input.dbRef,deployments:Object.freeze(deployments)});
}
function same(p,d,v){
 return v?.id===d.id&&v?.service===d.service&&v?.environment===p.environment&&v?.project===p.project;
}
function removed(v){
 return v.status==='REMOVED'&&v.runningReplicas===0&&v.activeExact===false;
}
function closedProof(p,v){
 return v?.run===p.run&&v?.role===p.role&&v?.dbRef===p.dbRef&&
  v.loginAllowed===false&&v.writerSessions===0&&v.scopedArtifacts===0&&v.legacyUntouched===true;
}
async function bounded(fn,ms){
 const controller=new AbortController();
 let timer;
 try{
  return await Promise.race([
   Promise.resolve().then(()=>fn(controller.signal)),
   new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('READBACK_TIMEOUT'));},ms);}),
  ]);
 }finally{clearTimeout(timer);}
}
async function retire(input,io,opts={}){
 const p=pin(input); // before even the first provider read
 const rounds=opts.rounds??70,timeout=opts.callTimeoutMs??2000,pollMs=opts.pollMs??750,windowMs=opts.windowMs??75000;
 if(!Number.isInteger(rounds)||rounds<2||rounds>80||
    !Number.isInteger(timeout)||timeout<1||timeout>10000||
    !Number.isInteger(pollMs)||pollMs<0||pollMs>1000||
    !Number.isInteger(windowMs)||windowMs<1||windowMs>90000)
  throw Error('INVALID_RETIREMENT_RETRY_LIMITS');
 const deadline=performance.now()+windowMs;
 const attempt=fn=>{
  const left=Math.floor(deadline-performance.now());
  if(left<1)throw Error('RETIREMENT_WINDOW_ENDED');
  return bounded(fn,Math.min(left,timeout));
 };
 const pause=async (n)=>{
  const ms=Math.min(pollMs,Math.floor(deadline-performance.now()));
  if(n+1<rounds&&ms>0)await new Promise(resolve=>setTimeout(resolve,ms));
 };
 async function one(d){
  let last='NOT_VERIFIED';
  const issued=new Set();
  for(let n=0;n<rounds&&performance.now()<deadline;n++){
   try{
    const v=await attempt(signal=>io.readDeployment(p,d,signal));
    if(!same(p,d,v))return {kind:d.kind,code:'IDENTITY_MISMATCH',removed:false};
    if(removed(v))return {kind:d.kind,code:'REMOVED_AND_DRAINED',removed:true};
    let op=null;
    if(CANCEL.has(v.status))op='deploymentCancel';
    else if(REMOVE.has(v.status))op='deploymentRemove';
    else if(v.status==='REMOVED'||TRANSITION.has(v.status))last='STATUS_NOT_SETTLED';
    else return {kind:d.kind,code:'UNKNOWN_STATUS',removed:false};
    if(op){
     last='ACTION_UNCONFIRMED';
     // Once per operation. A timeout is ambiguous, so poll exact ID;
     // never retry the same mutation or fall back to latest deployment.
     if(!issued.has(op)){
      issued.add(op);
      try{await attempt(signal=>io.changeDeployment(p,d,op,signal));}catch{}
     }
    }
   }catch{last='READBACK_UNAVAILABLE';}
   await pause(n);
  }
  return {kind:d.kind,code:last,removed:false};
 }
 async function db(){
  // Independent of the three Railway operations. No DB access or secrets
  // flow through the Railway provider adapter.
  try{await attempt(signal=>io.retireWriter(p,signal));}catch{}
  for(let n=0;n<rounds&&performance.now()<deadline;n++){
   try{
    if(closedProof(p,await attempt(signal=>io.readWriter(p,signal))))
     return {retired:true,code:'NOLOGIN_ZERO_SESSIONS_AND_ARTIFACTS'};
   }catch{}
   await pause(n);
  }
  return {retired:false,code:'WRITER_RETIREMENT_UNVERIFIED'};
 }
 const [deployment,writer]=await Promise.all([Promise.all(p.deployments.map(one)),db()]);
 let environmentClean=false;
 try{
  const env=await attempt(signal=>io.readEnvironment(p,signal));
  environmentClean=env?.project===p.project&&env?.environment===p.environment&&
   env?.environmentName===p.environmentName&&Array.isArray(env?.activeDeployments)&&
   env.activeDeployments.length===0&&env.pendingWork===0&&env.publicRoutes===0&&
   env.baselineUnchanged===true;
 }catch{}
 return {complete:environmentClean&&writer.retired&&deployment.every(d=>d.removed),
  deployment,writer,environmentClean};
}
// Official API contract for review. No token or URL is accepted by the core.
const GQL=Object.freeze({
 scopeRead:'query Scope($input: DeploymentListInput!, $first: Int) { deployments(input:$input,first:$first) { edges { node { id status } } pageInfo { hasNextPage } } }',
 deploymentCancel:'mutation Cancel($id: String!) { deploymentCancel(id:$id) }',
 deploymentRemove:'mutation Remove($id: String!) { deploymentRemove(id:$id) }',
});
module.exports={pin,retire,GQL};
