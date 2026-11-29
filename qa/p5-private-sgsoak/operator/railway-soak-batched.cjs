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
  if(!res.ok)throw Error('provider HTTP '+res.status);
  const r=await res.json();
  if(r.errors?.length||!r.data)throw Error('provider did not confirm');
  return r.data;
 }
 async function who(signal){
  const w=(await request('query { projectToken { projectId environmentId } }',{},signal)).projectToken;
  if(w?.projectId!==j.project||w.environmentId!==j.environment)throw Error('wrong Railway scope');
 }
 async function batch({project,environment,signal,includeLogs=false}){
  if(project!==j.project||environment!==j.environment)throw Error('wrong read scope');
  const vars=Object.fromEntries(roles.map(k=>[k,{projectId:project,environmentId:environment,serviceId:j.slots[k].service}]));
  const fields=roles.map(k=>k+': deployments(input:$'+k+',first:10){edges{node{id status meta}} pageInfo{hasNextPage}}').join(' ');
  const common='query($a:DeploymentListInput!,$b:DeploymentListInput!,$runner:DeploymentListInput!';
  const evidence=includeLogs?' runnerLogs: deploymentLogs(deploymentId:$rd,limit:35){timestamp message} dbLogs: deploymentLogs(deploymentId:$ad,limit:35){timestamp message}':'';
  if(includeLogs)Object.assign(vars,{rd:j.slots.runner.deployment,ad:j.slots.a.deployment});
  const d=await request(common+(includeLogs?',$rd:String!,$ad:String!':'')+
   '){projectToken{projectId environmentId} '+fields+evidence+'}',vars,signal);
  if(d.projectToken?.projectId!==j.project||d.projectToken?.environmentId!==j.environment)throw Error('wrong Railway scope');
  const rows=roles.flatMap(k=>{
   const x=d[k];if(x?.pageInfo?.hasNextPage!==false||!Array.isArray(x.edges))throw Error('incomplete provider listing');
   return x.edges.map(x=>({project,environment,service:j.slots[k].service,deployment:x.node.id,status:x.node.status,sha:x.node.meta?.commitHash}));
  });
  return {project,environment,complete:true,rows,runnerLogs:d.runnerLogs,dbLogs:d.dbLogs};
 }
 const read=p=>batch(p);
 return {read,async readEvidence(_j,signal){
  const s=await batch({project:j.project,environment:j.environment,signal,includeLogs:true});
  const observed=Object.fromEntries(roles.map(k=>[k,s.rows.filter(r=>r.service===j.slots[k].service)]));
  if(roles.some(k=>observed[k].length!==1||observed[k][0].sha!==j.sha||observed[k][0].deployment!==j.slots[k].deployment))throw Error('unexpected deployment identity');
  if(!Array.isArray(s.runnerLogs)||!Array.isArray(s.dbLogs))throw Error('provider logs unavailable');
  return {runnerLogs:s.runnerLogs,dbLogs:s.dbLogs,runnerExited:['CRASHED','FAILED','COMPLETED','REMOVED','REMOVING'].includes(observed.runner[0].status)};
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
  if(process.argv[3]==='probe'){
   const sample=await io.readEvidence(input.journal,AbortSignal.timeout(23000));
   console.log(JSON.stringify({transportVerified:true,runnerLogs:sample.runnerLogs.length,dbLogs:sample.dbLogs.length,runnerExited:sample.runnerExited}));return;
  }
  const read=io.readEvidence;
  let first=true;
  io.readEvidence=async(...args)=>{
   const v=await read(...args);
   if(first){first=false;console.log(JSON.stringify({firstBatchVerified:true,at:new Date().toISOString()}));}
   return v;
  };
  const r=await watchAndRemove({...input,io,pollMs:10000});
  console.log(JSON.stringify(r));if(r.cleanup.status!=='VERIFIED_REMOVED')process.exitCode=2;
 })().catch(e=>{console.error('SGSOAK_EXTERNAL_WATCH_UNVERIFIED');process.exitCode=2;});
}
