'use strict';
const {watchAndRemove}=require('./soak-external-watch.cjs');
const url='https://backboard.railway.com/graphql/v2';
const roles=['a','b','runner'];
function railwayIo(token,journal,fetcher=fetch){
 if(!/^rlwy_proj_[A-Za-z0-9_-]{16,200}$/.test(token??'')||!roles.every(k=>journal?.slots?.[k]?.deployment))
  throw Error('missing scoped Railway token or exact deployment IDs');
 const j=structuredClone(journal);
 async function request(query,variables,signal){
  const res=await fetcher(url,{method:'POST',redirect:'error',signal,
   headers:{'Content-Type':'application/json','Project-Access-Token':token},body:JSON.stringify({query,variables})});
  if(!res.ok)throw Error('provider read/write unavailable');
  const r=await res.json();
  if(r.errors?.length||!r.data)throw Error('provider did not confirm');
  return r.data;
 }
 async function who(signal){
  const w=(await request('query { projectToken { projectId environmentId } }',{},signal)).projectToken;
  if(w?.projectId!==j.project||w.environmentId!==j.environment)throw Error('wrong Railway scope');
 }
 async function read({project,environment,signal}){
  if(project!==j.project||environment!==j.environment)throw Error('wrong read scope');
  await who(signal);
  const lists=await Promise.all(roles.map(async k=>{
   const serviceId=j.slots[k].service;
   const d=(await request('query($input:DeploymentListInput!){deployments(input:$input,first:10){edges{node{id status meta}} pageInfo{hasNextPage}}}',
    {input:{projectId:project,environmentId:environment,serviceId}},signal)).deployments;
   if(d?.pageInfo?.hasNextPage!==false||!Array.isArray(d.edges))throw Error('incomplete provider listing');
   return d.edges.map(x=>({project,environment,service:serviceId,deployment:x.node.id,status:x.node.status,sha:x.node.meta?.commitHash}));
  }));
  return {project,environment,complete:true,rows:lists.flat()};
 }
 async function logs(deploymentId,signal){
  const v=await request('query($deploymentId:String!,$limit:Int){deploymentLogs(deploymentId:$deploymentId,limit:$limit){timestamp message}}',{deploymentId,limit:80},signal);
  if(!Array.isArray(v.deploymentLogs))throw Error('provider logs unavailable');
  return v.deploymentLogs;
 }
 return {read,async readEvidence(_j,signal){
  const s=await read({project:j.project,environment:j.environment,signal});
  const observed=Object.fromEntries(roles.map(k=>[k,s.rows.filter(r=>r.service===j.slots[k].service)]));
  if(roles.some(k=>observed[k].length!==1||observed[k][0].sha!==j.sha||observed[k][0].deployment!==j.slots[k].deployment))
   throw Error('unexpected deployment identity');
  const runnerExited=['CRASHED','FAILED','COMPLETED','REMOVED','REMOVING'].includes(observed.runner[0].status);
  const [runnerLogs,dbLogs]=await Promise.all(['runner','a'].map(k=>logs(j.slots[k].deployment,signal)));
  return {runnerLogs,dbLogs,runnerExited};
 },async act(x){
  const hit=roles.find(k=>j.slots[k].service===x.service&&j.slots[k].deployment===x.id);
  if(!hit||x.project!==j.project||x.environment!==j.environment||!['REMOVE','CANCEL'].includes(x.action))throw Error('wrong mutation scope');
  await who(x.signal);
  const op=x.action==='REMOVE'?'deploymentRemove':'deploymentCancel';
  return (await request('mutation($id:String!){'+op+'(id:$id)}',{id:x.id},x.signal))[op]===true;
 }};
}
module.exports={railwayIo};
if(require.main===module){
 (async()=>{
  const fs=require('node:fs');
  const input=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
  const io=railwayIo(process.env.RAILWAY_PROJECT_TOKEN,input.journal);
  const r=await watchAndRemove({...input,io});
  console.log(JSON.stringify(r));if(r.cleanup.status!=='VERIFIED_REMOVED')process.exitCode=2;
 })().catch(()=>{console.error('SGSOAK_EXTERNAL_WATCH_UNVERIFIED');process.exitCode=2;});
}
