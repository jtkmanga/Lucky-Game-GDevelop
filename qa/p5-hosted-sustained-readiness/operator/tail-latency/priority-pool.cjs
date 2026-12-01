'use strict';
// Offline candidate: share exactly two PostgreSQL connections. Prioritize
// already-admitted gameplay without reducing the old checkout-time budget.
function makePriorityPool(raw,{max=2,timeoutMs=1200,maxWaiting=128,turnBurst=6}={}){
 if(max!==2||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>1200)throw Error('invalid local pool budget');
 const turn=[],general=[];
 let active=0,burst=0,closed=false;
 const stats={maxActive:0,peakWaiting:0,expired:0,busy:0,turnChecks:0,generalChecks:0};
 const error=kind=>Object.assign(Error(kind),{code:kind});
 function dispatch(){
  while(!closed&&active<max&&(turn.length||general.length)){
   const takeTurn=turn.length&&(!general.length||burst<turnBurst);
   const job=(takeTurn?turn:general).shift();
   if(job.done)continue;
   if(takeTurn){burst++;stats.turnChecks++;}else{burst=0;stats.generalChecks++;}
   active++;stats.maxActive=Math.max(stats.maxActive,active);
   (async()=>{
    let client;
    const free=()=>{active--;dispatch();};
    try{client=await raw.connect();}
    catch(e){job.finish(e);free();return;}
    const release=client.release;
    if(job.done||closed){
     if(!job.done)job.finish(error('POOL_CLOSED'));
     try{release.call(client);}finally{free();}return;
    }
    let released=false;
    client.release=function(...args){
     if(released)throw Error('duplicate pool release');
     released=true;client.release=release;
     try{return release.apply(client,args);}finally{free();}
    };
    job.finish(null,client);
   })().catch(()=>{}); // driver release already returned the scheduler slot
  }
 }
 function acquire(high){
  if(closed)return Promise.reject(error('POOL_CLOSED'));
  if(turn.length+general.length>=maxWaiting){stats.busy++;return Promise.reject(error('POOL_WAIT_LIMIT'));}
  return new Promise((resolve,reject)=>{
   const q=high?turn:general,job={done:false,finish(e,c){
    if(job.done)return;job.done=true;clearTimeout(timer);if(e)reject(e);else resolve(c);
   }};
   const timer=setTimeout(()=>{
    const pos=q.indexOf(job);if(pos>=0)q.splice(pos,1);
    stats.expired++;job.finish(error('POOL_CHECKOUT_DEADLINE'));
   },timeoutMs);
   q.push(job);stats.peakWaiting=Math.max(stats.peakWaiting,turn.length+general.length);
   dispatch();
  });
 }
 const adapter=high=>({connect:()=>acquire(high),async query(...args){
  const client=await acquire(high);let fail;
  try{return await client.query(...args);}catch(e){fail=e;throw e;}
  finally{client.release(fail);}
 }});
 return {general:adapter(false),turn:adapter(true),stats:()=>({...stats}),close(){
  closed=true;
  for(const q of [turn,general])while(q.length)q.shift().finish(error('POOL_CLOSED'));
  return raw.end();
 }};
}
module.exports={makePriorityPool};
