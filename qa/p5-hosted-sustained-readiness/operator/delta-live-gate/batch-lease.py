"""Bounded coalescing for identical fenced renewals in the local capacity fixture."""
from pathlib import Path
import sys
root=Path(sys.argv[1]);b=root/'backend'
p=b/'supabase/room-lease-store.cjs';s=p.read_text()
a='  async release(roomId,ownerId,leaseEpoch){'
assert s.count(a)==1
s=s.replace(a,'''  async renewBatch(ownerId,entries,ttlSeconds=30){
   checkUuid(ownerId);
   if(!Array.isArray(entries)||entries.length<1||entries.length>24||!Number.isInteger(ttlSeconds)||ttlSeconds<10||ttlSeconds>120)
    throw Error('Invalid lease renewal batch');
   const seen=new Set();
   for(const e of entries){checkUuid(e.id);checkEpoch(e.epoch);if(seen.has(e.id))throw Error('Duplicate lease renewal');seen.add(e.id);}
   const q=await pool.query(`WITH ready AS MATERIALIZED (
    SELECT r.room_id,r.lease_epoch FROM lg_p5p_game.rooms r
    JOIN unnest($2::uuid[],$3::bigint[]) i(id,epoch) ON r.room_id=i.id AND r.lease_epoch=i.epoch
    WHERE r.lease_owner=$1::uuid AND r.lease_until>clock_timestamp() AND r.status='playing'
    ORDER BY r.room_id FOR NO KEY UPDATE OF r SKIP LOCKED
   )
   UPDATE lg_p5p_game.rooms r SET lease_until=clock_timestamp()+($4::integer*interval '1 second')
   FROM ready WHERE r.room_id=ready.room_id AND r.lease_epoch=ready.lease_epoch
    AND r.lease_owner=$1::uuid AND r.lease_until>clock_timestamp() AND r.status='playing'
   RETURNING r.room_id`,[ownerId,entries.map(e=>e.id),entries.map(e=>e.epoch),ttlSeconds]);
   return new Set(q.rows.map(e=>e.room_id));
  },
'''+a)
p.write_text(s)
p=b/'supabase/game-store.cjs';s=p.read_text()
a='  renewRoomLease:leases.renew,'
assert s.count(a)==1
p.write_text(s.replace(a,a+'\n  renewRoomLeaseBatch:leases.renewBatch,'))
p=b/'railway/secure-server.cjs';s=p.read_text()
a='function renewRoomLease(room,delayMs=RENEW_MS){'
assert s.count(a)==1
s=s.replace(a,'''const dueRenewals=new Map();
let renewalDrain=null,renewalBusy=false;
function queueLeaseRenewal(room){
 const old=dueRenewals.get(room.id);
 if(old)return old.epoch===room.leaseEpoch?old.promise:Promise.resolve(null);
 let complete;
 const promise=new Promise(resolve=>{complete=resolve;});
 dueRenewals.set(room.id,{id:room.id,epoch:room.leaseEpoch,resolve:complete,promise});
 if(!renewalDrain&&!renewalBusy)renewalDrain=setTimeout(flushLeaseRenewals,25);
 return promise;
}
async function flushLeaseRenewals(){
 renewalDrain=null;renewalBusy=true;
 try{
  while(dueRenewals.size){
   const entries=[...dueRenewals.values()].slice(0,24);
   entries.forEach(e=>dueRenewals.delete(e.id));
   try{
    const renewed=await store.renewRoomLeaseBatch(OWNER_ID,entries,LEASE_MS/1000);
    counters.leaseBatches++;counters.leaseBatchRenewed+=renewed.size;
    // A skipped/omitted row is NOT positive authority; defer to its exact
    // existing single-room verification, not to a silent heartbeat success.
    for(const e of entries)e.resolve(renewed.has(e.id)?true:null);
   }catch(e){counters.leaseBatchErrors++;for(const item of entries)item.resolve(null);}
  }
 }finally{renewalBusy=false;}
}
'''+a)
a='   const renewed=await store.renewRoomLease(room.id,OWNER_ID,room.leaseEpoch,LEASE_MS/1000);'
assert s.count(a)==1
s=s.replace(a,'''   let renewed=sharedQueue&&room.mode==='free'?await queueLeaseRenewal(room):null;
   if(renewed===null){
    if(room.halted||room.game.over||rooms.get(room.id)!==room)return;
    counters.leaseSingles++;
    renewed=await store.renewRoomLease(room.id,OWNER_ID,room.leaseEpoch,LEASE_MS/1000);
   }''')
s=s.replace('relayCommitAttempts:0};','relayCommitAttempts:0,leaseBatches:0,leaseBatchRenewed:0,leaseBatchErrors:0,leaseSingles:0};')
p.write_text(s)
