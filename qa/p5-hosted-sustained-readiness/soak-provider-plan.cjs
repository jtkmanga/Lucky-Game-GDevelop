'use strict';
// Offline adapter contract. Intentionally no API calls or account tokens.
// A live adapter must bind project/environment and authenticate its readbacks.
const id=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const roles=['a','b','runner'];
const live=new Set(['BUILDING','DEPLOYING','INITIALIZING','QUEUED','WAITING','NEEDS_APPROVAL','SUCCESS','COMPLETED','CRASHED','FAILED','SLEEPING','REMOVING','REMOVED']);
const cancel=new Set(['BUILDING','INITIALIZING','QUEUED','WAITING','NEEDS_APPROVAL']);
function planStop({manifest,rows,now,deadline,startedAt,lastHeartbeat,badState=false,runnerExited=false}={}){
 const refuse=()=>({state:'UNVERIFIED',actions:[]});
 if(!manifest||!id.test(manifest.project)||!id.test(manifest.environment)||!/^[0-9a-f]{40}$/.test(manifest.sha)||
   !Array.isArray(rows)||rows.length!==3||!roles.every(k=>id.test(manifest.services?.[k])&&id.test(manifest.deployments?.[k]))||
   new Set(roles.map(k=>manifest.services[k])).size!==3||
   ![now,deadline,startedAt].every(Number.isSafeInteger)||now<startedAt||deadline<=startedAt||
   deadline-startedAt>4200000||
   (lastHeartbeat!==null&&(!Number.isSafeInteger(lastHeartbeat)||lastHeartbeat<startedAt||lastHeartbeat>now))||
   typeof runnerExited!=='boolean'||typeof badState!=='boolean')return refuse();
 const row=Object.fromEntries(roles.map(k=>[k,rows.filter(r=>r?.service===manifest.services[k])]));
 if(!roles.every(k=>row[k].length===1&&row[k][0].environment===manifest.environment&&
   row[k][0].sha===manifest.sha&&row[k][0].project===manifest.project&&row[k][0].deployment===manifest.deployments[k]&&live.has(row[k][0].status))||
   new Set(rows.map(x=>x.deployment)).size!==3)return refuse();
 if(rows.every(x=>x.status==='REMOVED'))return {state:'REMOVED',actions:[]};
 if(now<deadline&&!runnerExited&&!badState&&now-(lastHeartbeat??startedAt)<45000)
  return {state:'MONITOR',actions:[]};
 const actions=roles.map(k=>row[k][0]).filter(r=>!['REMOVED','REMOVING','DEPLOYING'].includes(r.status))
  .map(r=>({id:r.deployment,action:cancel.has(r.status)?'CANCEL':'REMOVE'}));
 return {state:'STOP_REQUIRED',actions};
}
module.exports={planStop};
