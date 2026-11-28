'use strict';
// Transport-independent read-only resume. The adapter must authenticate
// peer owners and forward the already verified UID (never a client field).
function resumeViaOwner({route,callOwner,timeoutMs=750}){
 if(typeof route!=='function'||typeof callOwner!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>5000)
  throw Error('invalid resume dependencies');
 return async function resume(verifiedUid){
  const ctl=new AbortController();
  let timer;
  const deadline=new Promise(resolve=>{timer=setTimeout(()=>{ctl.abort();resolve({status:'retry'});},timeoutMs);});
  try{
   return await Promise.race([deadline,(async()=>{
    const before=await route(verifiedUid,ctl.signal);
    if(ctl.signal.aborted)return {status:'retry'};
    if(!before)return {status:'not_ready'};
    let snap;
    try{
     snap=await callOwner(before.lease_owner,{
      uid:verifiedUid,roomId:before.room_id,epoch:before.lease_epoch
     },ctl.signal);
     if(!snap||snap.room_id!==before.room_id||snap.seat!==before.seat||ctl.signal.aborted)return {status:'retry'};
     const latest=await route(verifiedUid,ctl.signal);
     if(!latest||latest.room_id!==before.room_id||latest.lease_owner!==before.lease_owner||
        latest.lease_epoch!==before.lease_epoch||latest.seat!==before.seat||ctl.signal.aborted)
      return {status:'retry'};
     return {status:'resumed',snapshot:snap,epoch:before.lease_epoch};
    }catch{return {status:'retry'};}
   })()]);
  }catch{return {status:'retry'};}
  finally{clearTimeout(timer);}
 };
}
module.exports={resumeViaOwner};
