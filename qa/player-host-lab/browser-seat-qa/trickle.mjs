// Bounded per-peer/epoch state. Candidate addresses travel only to the other
// admitted peer and are never sent to metrics or console output.
const LIMIT=32;
export function trickle(pc,{epoch,activeEpoch,sendIce,onError=()=>{},onTrace=()=>{}}){
 let localReady=false,remoteReady=false,closed=false,localEnd=false,localCount=0,remoteCount=0,tail=Promise.resolve(), outgoingTail=Promise.resolve();
 const out=[],incoming=[],ended=new Set();
 const active=()=>!closed&&activeEpoch()===epoch;
 const push=(q,x)=>{if(q.length>=LIMIT)throw Error('ICE_BOUNDED');q.push(x);};
 function emit(ice){
  outgoingTail=outgoingTail.then(()=>{if(active())return Promise.resolve(sendIce(ice)).then(()=>onTrace('acked',ice));}).catch(onError);
 }
 pc.onicecandidate=({candidate})=>{
  if(!active())return;
  const scoped=typeof candidate?.candidate==='string'&&(candidate.sdpMid!=null||candidate.sdpMLineIndex!=null);
  if(candidate!=null&&!scoped){onError(Error('ICE_LOCAL_SCOPE'));return;}
  const value=scoped?{candidate:candidate.candidate,sdpMid:candidate.sdpMid??null,
   sdpMLineIndex:candidate.sdpMLineIndex??null,usernameFragment:candidate.usernameFragment??null}:null;
  if(value?.candidate===''){
   const scope=JSON.stringify([value.sdpMid,value.sdpMLineIndex,value.usernameFragment]);
   if(ended.has(scope))return;
   if(ended.size>=LIMIT){onError(Error('ICE_BOUNDED'));return;}
   ended.add(scope);
  }
  if(value===null){if(localEnd||ended.size>0)return;localEnd=true;}
  try{if(++localCount>LIMIT)throw Error('ICE_BOUNDED');onTrace('local',value);if(localReady)emit(value);else push(out,value);}catch(e){onError(e);}
 };
 async function add(ice){await pc.addIceCandidate(ice);if(active())onTrace('applied',ice);}
 function seq(fn){
  const job=tail.then(()=>{if(active())return fn();});tail=job.catch(()=>{});return job;
 }
 return {
  async publish(desc,sendDescription){
   if(!active())return;
   await pc.setLocalDescription(desc);
   if(!active())return;
   // Signal the original SDP immediately. Separately deliver late candidates.
   await sendDescription({type:desc.type,sdp:desc.sdp});
   localReady=true;for(const ice of out.splice(0))emit(ice);
  },
  remote(desc){return seq(async()=>{
   await pc.setRemoteDescription(desc);if(!active())return;
   remoteReady=true;
   for(const ice of incoming.splice(0)){if(!active())return;await add(ice);}
  });},
  receive(ice){return seq(async()=>{if(++remoteCount>LIMIT)throw Error('ICE_BOUNDED');if(remoteReady)await add(ice);else push(incoming,ice);});},
  close(){closed=true;out.length=0;incoming.length=0;pc.onicecandidate=null;pc.close();}
 };
}

// Never export the raw candidate, URL, or error text from a field device.
export function candidateType(ice){
 return typeof ice?.candidate==='string'?/\btyp (host|srflx|prflx|relay)(?: |$)/.exec(ice.candidate)?.[1]??null:null;
}

// Counts only; never expose address, port, ID, credentials, or STUN/TURN URL.
export function summarizeIceChecks(stats){
 const counts={pairs:0,checksSent:0,responsesReceived:0,nominated:0,states:{}};
 for(const r of stats.values()){
  if(r.type!=='candidate-pair')continue;
  counts.pairs++;
  if(Number.isSafeInteger(r.requestsSent)&&r.requestsSent>=0)counts.checksSent+=r.requestsSent;
  if(Number.isSafeInteger(r.responsesReceived)&&r.responsesReceived>=0)counts.responsesReceived+=r.responsesReceived;
  if(r.nominated===true)counts.nominated++;
  if(['frozen','waiting','in-progress','failed','succeeded'].includes(r.state))counts.states[r.state]=(counts.states[r.state]??0)+1;
 }
 return counts;
}
