'use strict';
const id=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const pin=/^[a-f0-9]{40}$/;
const roles=['a','b','runner'];
const knownState=new Set(['QUEUED','INITIALIZING','BUILDING','WAITING','NEEDS_APPROVAL','DEPLOYING','SUCCESS','CRASHED','FAILED','SLEEPING','COMPLETED','REMOVING','REMOVED','CANCELING','CANCELED']);
function candidates(j,s){
 if(!id.test(j?.project??'')||!id.test(j?.environment??'')||!pin.test(j?.sha??'')||
  !roles.every(k=>id.test(j.slots?.[k]?.service??''))||
  new Set(roles.map(k=>j.slots[k].service)).size!==roles.length||
  s?.project!==j.project||s.environment!==j.environment||s.complete!==true||!Array.isArray(s.rows)||
  !Number.isSafeInteger(s.observedAt)||s.observedAt<=0||
  s.rows.some(r=>!roles.some(k=>j.slots[k].service===r?.service)))return [];
 const out=[];
 const ids=s.rows.map(r=>r.deployment);
 if(new Set(ids).size!==ids.length)return [];
 for(const k of roles){
  const slot=j.slots[k],rs=s.rows.filter(r=>r.service===slot.service);
  if(slot.deployment!==null||slot.attempted!==true||slot.emptyProof!==true||slot.oneApply!==true||
   s.sourceSealed?.[k]!==true||rs.length!==1||!Number.isSafeInteger(slot.issuedAt)||slot.issuedAt<=0||
   s.observedAt<slot.issuedAt||s.observedAt-slot.issuedAt>4_200_000)continue;
  const [r]=rs,at=Date.parse(r.createdAt);
  if(r.project!==j.project||r.environment!==j.environment||r.sha!==j.sha||
   r.url!==null||r.reason!=='deploy'||!id.test(r.deployment??'')||
   !knownState.has(r.status)||!Number.isSafeInteger(at)||at<slot.issuedAt||at>s.observedAt||
   roles.some(x=>j.slots[x].deployment===r.deployment))continue;
  out.push({role:k,id:r.deployment});
 }
 return out;
}
function recoverLost(j,first,second){
 if(!Number.isSafeInteger(first?.observedAt)||!Number.isSafeInteger(second?.observedAt)||
   second.observedAt<=first.observedAt||second.observedAt-first.observedAt>30000)return [];
 const last=candidates(j,second);
 return candidates(j,first).filter(a=>last.some(b=>a.role===b.role&&a.id===b.id));
}
module.exports={recoverLost};
