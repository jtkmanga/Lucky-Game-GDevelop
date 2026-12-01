'use strict';
const {performance}=require('node:perf_hooks');
function createSnapshotCache({maxRooms,maxPending,ttlMs,maxSnapshotBytes=32768,authorized,current,load,clock=()=>performance.now()}){
 if(!Number.isInteger(maxRooms)||maxRooms<1||maxRooms>10000||
    !Number.isInteger(maxPending)||maxPending<1||maxPending>maxRooms||
    !Number.isInteger(ttlMs)||ttlMs<1||ttlMs>5000||
    !Number.isInteger(maxSnapshotBytes)||maxSnapshotBytes<1||maxSnapshotBytes>65536||
    [authorized,current,load].some(f=>typeof f!=='function'))throw Error('invalid cache limits');
 const cache=new Map(),pending=new Map();
 const ok=f=>f&&typeof f.room==='string'&&f.room.length>0&&Number.isSafeInteger(f.epoch)&&f.epoch>0&&
  Number.isSafeInteger(f.revision)&&f.revision>=0;
 const same=(a,b)=>ok(a)&&ok(b)&&a.room===b.room&&a.epoch===b.epoch&&a.revision===b.revision;
 function immutable(value){
  const serialized=JSON.stringify(value);
  if(Buffer.byteLength(serialized)>maxSnapshotBytes)throw Error('snapshot exceeds size limit');
  const stable=JSON.parse(serialized);
  function freeze(v){if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}}
  freeze(stable);
  return stable;
 }
 const covers=(room,entry)=>entry?.until>clock()&&same(entry.value,current(room));
 async function get(actor,room){
  // Join authorization is supplied by the trusted server, never by input.
  // Every delivery still checks the current verified caller's membership.
  if(!authorized(actor,room))throw Error('snapshot membership absent');
  const f=current(room);
  if(!ok(f)||f.room!==room)throw Error('snapshot authority absent');
  const hit=cache.get(room);
  if(hit&&covers(room,hit)){
   cache.delete(room);cache.set(room,hit);
   return hit.value;
  }
  const item=pending.get(room);
  if(item&&!same(item.fence,f))throw Error('older snapshot still draining');
  let promise=item?.value;
  if(!promise){
   if(pending.size>=maxPending)throw Error('snapshot load limit reached');
   // Defer invocation until this miss has reserved a slot in the map.
   promise=Promise.resolve().then(()=>load(f)).then(result=>{
    if(!same(result,f)||!same(f,current(room))||result.source!=='durable-read')
     throw Error('snapshot fence changed');
    const value=immutable(result),entry={value,until:clock()+ttlMs};
    cache.delete(room);cache.set(room,entry);
    if(cache.size>maxRooms)cache.delete(cache.keys().next().value);
    return value;
   }).finally(()=>{if(pending.get(room)?.value===promise)pending.delete(room);});
   pending.set(room,{fence:f,value:promise});
  }
  const value=await promise;
  // Membership and fence can change while callers wait for the single read.
  if(!authorized(actor,room)||!same(value,current(room)))
   throw Error('snapshot delivery no longer authorized');
  return value;
 }
 return {get,sizes:()=>({rooms:cache.size,pending:pending.size})};
}
module.exports={createSnapshotCache};
