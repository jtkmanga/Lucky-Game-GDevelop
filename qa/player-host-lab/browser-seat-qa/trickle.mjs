// Bounded per-peer/epoch state. Candidate addresses travel only to the other
// admitted peer and are never sent to metrics or console output.
const LIMIT=32;
export function trickle(pc,{epoch,activeEpoch,sendIce,onError=()=>{}}){
 let localReady=false,remoteReady=false,closed=false,localEnd=false,localCount=0,remoteCount=0,tail=Promise.resolve(), outgoingTail=Promise.resolve();
 const out=[],incoming=[];
 const active=()=>!closed&&activeEpoch()===epoch;
 const push=(q,x)=>{if(q.length>=LIMIT)throw Error('ICE_BOUNDED');q.push(x);};
 function emit(ice){
  outgoingTail=outgoingTail.then(()=>{if(active())return sendIce(ice);}).catch(onError);
 }
 pc.onicecandidate=({candidate})=>{
  if(!active())return;
  const hasCandidate=typeof candidate?.candidate==='string'&&candidate.candidate.length>0;
  const value=hasCandidate?{candidate:candidate.candidate,sdpMid:candidate.sdpMid??null,
   sdpMLineIndex:candidate.sdpMLineIndex??null,usernameFragment:candidate.usernameFragment??null}:null;
  if(!hasCandidate){if(localEnd)return;localEnd=true;}
  try{if(++localCount>LIMIT)throw Error('ICE_BOUNDED');if(localReady)emit(value);else push(out,value);}catch(e){onError(e);}
 };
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
   for(const ice of incoming.splice(0)){if(!active())return;await pc.addIceCandidate(ice);}
  });},
  receive(ice){return seq(async()=>{if(++remoteCount>LIMIT)throw Error('ICE_BOUNDED');if(remoteReady)await pc.addIceCandidate(ice);else push(incoming,ice);});},
  close(){closed=true;out.length=0;incoming.length=0;pc.onicecandidate=null;pc.close();}
 };
}

// Never export the raw candidate, URL, or error text from a field device.
export function candidateType(ice){
 return typeof ice?.candidate==='string'?/\btyp (host|srflx|prflx|relay)(?: |$)/.exec(ice.candidate)?.[1]??null:null;
}
