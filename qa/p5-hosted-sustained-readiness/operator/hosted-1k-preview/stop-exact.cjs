'use strict';
// Provider-independent contract. No network adapter is included.
const terminal='REMOVED';
async function within(fn,ms){
 const controller=new AbortController(),{signal}=controller;
 let timer;
 try{return await Promise.race([Promise.resolve().then(()=>fn(signal)),
  new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('STOP_ADAPTER_TIMEOUT'));},ms);})]);}
 finally{clearTimeout(timer);}
}
async function stopExact({target,read,stop,nap,maxPolls=10,callMs=5000}){
 if(!target?.environment||!Array.isArray(target.items)||target.items.length!==6||
    new Set(target.items.map(x=>x.service)).size!==6||new Set(target.items.map(x=>x.deployment)).size!==6||
    target.items.some(x=>!x.service||!x.deployment||x.environment!==target.environment)||!Number.isInteger(maxPolls)||maxPolls<2||maxPolls>10||!Number.isInteger(callMs)||callMs<10||callMs>5000)
  throw Error('STOP_PLAN_REFUSED');
 const valid=(v,x)=>v&&v.service===x.service&&v.deployment===x.deployment&&v.environment===target.environment&&typeof v.status==='string';
 const inspect=x=>within(signal=>read(x,signal),callMs);
 const first=await Promise.all(target.items.map(inspect));
 if(first.some((v,i)=>!valid(v,target.items[i])))throw Error('STOP_IDENTITY_MISMATCH');
 await Promise.allSettled(target.items.map((x,i)=>first[i].status===terminal?null:within(signal=>stop(x,signal),callMs)));
 let clean=0;
 for(let i=0;i<maxPolls;i++){
  const states=await Promise.allSettled(target.items.map(inspect));
  if(states.every((x,k)=>x.status==='fulfilled'&&valid(x.value,target.items[k])&&x.value.status===terminal)){if(++clean===2)return true;}
  else clean=0;
  await within(nap,callMs);
 }
 return false;
}
module.exports={stopExact};
