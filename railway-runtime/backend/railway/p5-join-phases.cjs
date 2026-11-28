'use strict';
const {performance}=require('node:perf_hooks');
const PHASES=[
 'auth','player','register','register_checkout','register_lock','allocate','allocate_checkout',
 'seat_bind','join_to_wait','join_to_state'
];
const LIMIT=64;
function createJoinPhaseProbe({flag,hosted,emit=console.log,now=()=>performance.now()}){
 if(flag===undefined||flag==='false')return null;
 if(flag!=='true'||!hosted?.scope)throw Error('P5_PHASES_REQUIRE_SCOPED_HOST');
 const bins=new Map(PHASES.map(k=>[k,{n:0,min:null,max:null,sum:0,errors:0,overflow:0}]));
 const attempts=new WeakMap();
 let first=false,final=false,scheduled=null;
 function record(phase,started,error=false){
  if(final||!bins.has(phase))return;
  const data=bins.get(phase),d=now()-started;
  if(!Number.isFinite(d)||d<0)return;
  if(data.n===LIMIT){data.overflow=Math.min(65535,data.overflow+1);return;}
  const ms=Math.min(900000,Math.round(d));
  data.n++;
  data.min=data.min===null?ms:Math.min(ms,data.min);data.max=data.max===null?ms:Math.max(ms,data.max);
  data.sum+=ms;if(error)data.errors++;
 }
 async function span(phase,fn){
  const at=now();
  try{const v=await fn();record(phase,at);return v;}
  catch(e){record(phase,at,true);throw e;}
 }
 function accepted(socket,at){
  // Caller invokes this only after successful authenticated scope checks.
  if(attempts.has(socket)||!Number.isFinite(at))return;
  attempts.set(socket,{at,wait:false,state:false});
  record('auth',at);
 }
 function flush(reason){
  if(reason==='first'&&!first&&!final){first=true;}
  else if(reason==='final'&&!final){final=true;if(scheduled)clearImmediate(scheduled);}
  else return;
  if(![...bins.values()].some(x=>x.n))return;
  const phases=Object.fromEntries([...bins.entries()].filter(([,x])=>x.n).map(([k,x])=>[k,{...x}]));
  // Diagnostics must never interrupt gameplay or provider shutdown.
  try{emit('P5_JOIN_PHASE_V1 '+JSON.stringify({event:reason,phases}));}catch{}
 }
 function frame(socket,{type,event,revision,preparing}){
  const a=attempts.get(socket);
  if(!a)return;
  if(type==='waiting'&&!preparing&&!a.wait){a.wait=true;record('join_to_wait',a.at);}
  if(type==='state'&&revision===0&&event?.type==='start'&&!a.state){
   a.state=true;record('join_to_state',a.at);
   if(!scheduled&&!first&&!final){scheduled=setImmediate(()=>flush('first'));scheduled.unref?.();}
  }
 }
 return Object.freeze({span,start:now,accepted,frame,close:()=>flush('final')});
}
module.exports={createJoinPhaseProbe};
