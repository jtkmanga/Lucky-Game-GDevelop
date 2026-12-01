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
