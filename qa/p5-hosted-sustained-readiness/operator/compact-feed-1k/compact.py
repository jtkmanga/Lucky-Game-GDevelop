from pathlib import Path
import sys
p=Path(sys.argv[1])/'backend/railway/remote-room-feed.cjs'
s=p.read_text()
def replace(a,b):
 global s
 if s.count(a)!=1: raise RuntimeError(a)
 s=s.replace(a,b)
replace('SELECT q.uid AS subscriber_uid,r.room_id,','SELECT q.request_slot::int AS request_slot,')
replace('     r.deadline_ms,r.status,(r.game_state',"""     CASE WHEN q.delivered IS NULL OR r.revision>q.delivered OR q.forming THEN r.deadline_ms END AS deadline_ms,
     r.status,(r.game_state""")
replace("     floor(extract(epoch FROM statement_timestamp())*1000)::bigint::text AS sample_ms,","     CASE WHEN q.delivered IS NULL THEN floor(extract(epoch FROM statement_timestamp())*1000)::bigint::text END AS sample_ms,")
replace("""     floor(extract(epoch FROM (h.expires_at-interval '1.5 seconds'))*1000)::bigint::text AS pulse_ms,
     coalesce(greatest(0,least(1500,floor(extract(epoch FROM (least(h.expires_at,r.lease_until)-statement_timestamp()))*1000))),0)::int AS pulse_left,
     (s.n-1)::int AS seat,t.event_type,t.actor_index,t.roll,""","""     CASE WHEN r.status='playing' AND s.n-1=(r.game_state->>'current')::int AND h.expires_at>statement_timestamp()
      THEN floor(extract(epoch FROM (h.expires_at-interval '1.5 seconds'))*1000)::bigint::text END AS pulse_ms,
     CASE WHEN r.status='playing' AND s.n-1=(r.game_state->>'current')::int AND h.expires_at>statement_timestamp()
      THEN greatest(0,least(1500,floor(extract(epoch FROM (least(h.expires_at,r.lease_until)-statement_timestamp()))*1000)))::int END AS pulse_left,
     (s.n-1)::int AS seat,
     CASE WHEN q.delivered IS NULL OR r.revision>q.delivered THEN t.event_type END AS event_type,
     CASE WHEN q.delivered IS NULL OR r.revision>q.delivered THEN t.actor_index END AS actor_index,
     CASE WHEN q.delivered IS NULL OR r.revision>q.delivered THEN t.roll END AS roll,""")
replace('q(room_id,uid,forming,recover,delivered)','WITH ORDINALITY q(room_id,uid,forming,recover,delivered,request_slot)')
replace('  return r.rows;','''  // SQL still checks membership for the exact room and UID of each slot.
  // Rebuild those input IDs only after validating the server-assigned cursor.
  const seen=new Set();
  return r.rows.map(({request_slot,...row})=>{
   if(!Number.isInteger(request_slot)||request_slot<1||request_slot>entries.length||seen.has(request_slot))
    throw Error('invalid room feed request slot');
   seen.add(request_slot);
   const input=entries[request_slot-1];
   return {...row,subscriber_uid:input.uid,room_id:input.roomId};
  });''')
p.write_text(s)
