"""Local-only diagnostic for a rejected relay command; never re-offers."""
from pathlib import Path
import sys
rail=Path(sys.argv[1])/'backend/railway'
p=rail/'roll-mailbox.cjs';s=p.read_text()
a='  async checkStartup(){'
assert s.count(a)==1
s=s.replace(a,'''  async inspectOffer(roomId,uid,generation,leaseEpoch,revision){
   const r=await pool.query(`SELECT
    r.lease_epoch=$4 AS epoch_ok,r.revision=$5 AS revision_ok,
    r.status='playing' AND r.mode='free' AS playing,
    r.lease_until>clock_timestamp() AS lease_ok,
    r.deadline_ms>extract(epoch FROM clock_timestamp())*1000 AS deadline_ok,
    r.seats->(r.game_state->>'current')::int->>'uid'=$2::uuid::text AS actor_ok,
    EXISTS(SELECT 1 FROM lg_p5p_relay.connections c WHERE c.room_id=$1 AND c.uid=$2 AND c.generation=$3) AS seat_ok,
    EXISTS(SELECT 1 FROM lg_p5p_relay.owner_pulse p WHERE p.owner_id=r.lease_owner AND p.expires_at>clock_timestamp()) AS pulse_ok,
    EXISTS(SELECT 1 FROM lg_p5p_relay.commands c WHERE c.room_id=$1 AND c.uid=$2 AND c.generation=$3 AND c.lease_epoch=$4 AND c.revision=$5) AS duplicate
    FROM lg_p5p_game.rooms r WHERE r.room_id=$1`,[roomId,uid,generation,leaseEpoch,revision]);
   return r.rows[0]??{absent:true};
  },
'''+a)
p.write_text(s)
p=rail/'secure-server.cjs';s=p.read_text()
a='async function requestRelayRoll(ws,epoch,revision){'
assert s.count(a)==1
s=s.replace(a,'let offerProbes=0;\n'+a)
a="  send(ws,{type:'error',message:'ยังไม่ถึงตาหรือห้องกำลังอัปเดต'});return false;"
assert s.count(a)==1
s=s.replace(a,'''  if(b&&offerProbes++<3)void store.rollMailbox.inspectOffer(b.roomId,b.uid,b.generation,epoch,revision)
   .then(d=>console.error('QA offer readback',JSON.stringify(d)),()=>{});
'''+a)
p.write_text(s)
