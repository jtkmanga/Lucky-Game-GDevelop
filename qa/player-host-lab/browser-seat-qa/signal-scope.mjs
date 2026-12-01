// Private QA room signalling contract. Current room/epoch comes from trusted authority.
export function routeDescription(message,sender,current){
 if(!message||Object.keys(message).length!==4)throw Error('SIGNAL_FIELDS');
 const {to,epoch,type,sdp}=message;
 if(!Number.isInteger(sender)||!Number.isInteger(to)||sender===to||
    !current?.seats?.includes(sender)||!current.seats.includes(to))throw Error('SIGNAL_SEAT');
 if(!Number.isInteger(epoch)||epoch!==current.epoch)throw Error('SIGNAL_EPOCH');
 if((type==='offer'&&sender!==current.host)||(type==='answer'&&to!==current.host)||
    !['offer','answer'].includes(type))throw Error('SIGNAL_DIRECTION');
 if(typeof sdp!=='string'||sdp.length<4||new TextEncoder().encode(sdp).length>24000||!sdp.startsWith('v=0'))throw Error('SIGNAL_SIZE');
 // Send only to the recipient's active connection. Never return SDP to logs/evidence.
 return {from:sender,to,epoch,type,sdp};
}

export function routeCandidate(message,sender,current){
 if(!message||Object.keys(message).length!==3||!Object.hasOwn(message,'ice'))throw Error('ICE_FIELDS');
 const {to,epoch,ice}=message;
 if(!current?.seats?.includes(to)||!current.seats.includes(sender)||sender===to)throw Error('SIGNAL_SEAT');
 if(epoch!==current.epoch)throw Error('SIGNAL_EPOCH');
 if(sender!==current.host&&to!==current.host)throw Error('SIGNAL_DIRECTION');
 if(ice!==null){
  const keys=['candidate','sdpMid','sdpMLineIndex','usernameFragment'];
  if(!ice||typeof ice!=='object'||Object.keys(ice).length!==keys.length||keys.some(k=>!Object.hasOwn(ice,k))||
    typeof ice.candidate!=='string'||(ice.candidate!==''&&!ice.candidate.startsWith('candidate:'))||ice.candidate.length>2048||
    !(ice.sdpMid===null||typeof ice.sdpMid==='string'&&ice.sdpMid.length<=80)||
    !(ice.sdpMLineIndex===null||Number.isInteger(ice.sdpMLineIndex)&&ice.sdpMLineIndex>=0&&ice.sdpMLineIndex<=128)||
    (ice.sdpMid===null&&ice.sdpMLineIndex===null)||
    !(ice.usernameFragment===null||typeof ice.usernameFragment==='string'&&ice.usernameFragment.length<=256))throw Error('ICE_VALUE');
 }
 return {from:sender,to,epoch,ice};
}

// Bind negotiation to both socket incarnations, not just the host epoch.
export function pairGeneration(versions,a,b){
 const low=Math.min(a,b),high=Math.max(a,b);
 return low!==high&&versions[low]>0&&versions[high]>0?versions[low]+':'+versions[high]:null;
}
