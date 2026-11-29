'use strict';
const {performance}=require('node:perf_hooks');
const {setTimeout:sleep}=require('node:timers/promises');
const ID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const roles=['a','b','runner'];
const cancel=new Set(['QUEUED','INITIALIZING','BUILDING','WAITING','NEEDS_APPROVAL']);
const remove=new Set(['SUCCESS','CRASHED','COMPLETED','FAILED','SLEEPING']);
const terminal=new Set(['REMOVED','CANCELED']);
const intermediate=new Set(['DEPLOYING','REMOVING','CANCELING']);
function valid(j){
 return j&&ID.test(j.project??'')&&ID.test(j.environment??'')&&/^[a-f0-9]{40}$/.test(j.sha??'')&&
 roles.every(k=>ID.test(j.slots?.[k]?.service??'')&&
  (j.slots[k].deployment===null||ID.test(j.slots[k].deployment??'')))&&
 new Set(roles.map(k=>j.slots[k].service)).size===3&&
 new Set(roles.map(k=>j.slots[k].deployment).filter(Boolean)).size===roles.filter(k=>j.slots[k].deployment).length;
}
function inspect(j,s){
 if(!valid(j)||s?.project!==j.project||s.environment!==j.environment||s.complete!==true||!Array.isArray(s.rows)||
    s.rows.some(r=>!roles.some(k=>r?.service===j.slots[k].service)))return {scope:false,actions:[],unresolved:roles};
 const unresolved=[],actions=[];
 for(const k of roles){
  const slot=j.slots[k], rs=s.rows.filter(r=>r.service===slot.service);
  if(!rs.length){
   if(slot.deployment!==null||s.sourceSealed?.[k]!==true)unresolved.push(k);
   continue;
  }
  if(rs.length!==1||slot.deployment===null){
   unresolved.push(k);continue;
  }
  const [r]=rs;
  if(r.deployment!==slot.deployment||r.sha!==j.sha||r.project!==j.project||r.environment!==j.environment){
   unresolved.push(k);continue;
  }
  if(terminal.has(r.status))continue;
  unresolved.push(k);
  if(cancel.has(r.status)||remove.has(r.status))actions.push({role:k,service:slot.service,id:r.deployment,
   action:cancel.has(r.status)?'CANCEL':'REMOVE'});
  // Unknown states and intermediate states never trigger a guessed mutation.
 }
 return {scope:true,actions,unresolved};
}
async function bounded(invoke,ms){
 const controller=new AbortController();let t;
 try{
  return await Promise.race([Promise.resolve().then(()=>invoke(controller.signal)),
   new Promise((_,bad)=>{t=setTimeout(()=>{controller.abort();bad(Error('QA_OP_TIMEOUT'));},ms);})]);
 }finally{clearTimeout(t);}
}
async function reconcile({journal,io,windowMs=120000,pollMs=3000,requestMs=5000}={}){
 if(!valid(journal)||!io||typeof io.read!=='function'||typeof io.act!=='function'||
   ![windowMs,pollMs,requestMs].every(x=>Number.isSafeInteger(x)&&x>0)||
   windowMs>180000||pollMs>10000||requestMs>18000)throw Error('invalid scoped reconciliation');
 // Keep authorization stable for the whole cleanup, even across awaits.
 const j=structuredClone(journal),end=performance.now()+windowMs;
 let reads=0,issued=0,unknown=0,verifiedEmpty=0,last=roles;
 for(;;){
  let remaining=Math.floor(end-performance.now());
  if(remaining<=0)break;
  let obj;
  try{obj=await bounded(signal=>io.read({project:j.project,environment:j.environment,signal}),Math.min(requestMs,remaining));}
  catch{unknown++;}
  reads++;
  const current=inspect(j,obj);
  last=current.unresolved;
  if(!current.scope){verifiedEmpty=0;if(obj)unknown++;}
  else if(!last.length){
   verifiedEmpty++;
   if(verifiedEmpty>=2)return {status:'VERIFIED_REMOVED',reads,issued,unknown};
  }else{
   verifiedEmpty=0;
   for(const action of current.actions){
    remaining=Math.floor(end-performance.now());if(remaining<=0)break;
    issued++;
    try{
     const ack=await bounded(signal=>io.act({...action,project:j.project,environment:j.environment,signal}),Math.min(requestMs,remaining));
     if(ack!==true)unknown++;
    }catch{unknown++;}
   }
  }
  remaining=Math.floor(end-performance.now());
  if(remaining<=0)break;
  await sleep(Math.min(pollMs,remaining));
 }
 return {status:'CLEANUP_UNCONFIRMED',reads,issued,unknown,unresolved:[...last]};
}
module.exports={inspect,reconcile};
