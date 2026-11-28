'use strict';
// Source-only trial. No environment value or player input can enable it.
// The local QA preload enables it on its disposable fixtures only.
function enableRoomFeed(){return false;}
const MAX_OBSERVERS=64; // bounded local 100-socket QA; not a hosted capacity setting
function makeRoomFeedReader(pool){
 async function batch(entries){
  if(!Array.isArray(entries)||entries.length>MAX_OBSERVERS)throw Error('bounded room feed required');
  if(!entries.length)return [];
  const r=await pool.query(`SELECT q.uid AS subscriber_uid,r.room_id,
     r.revision::text,r.lease_epoch::text,r.game_state,r.deadline_ms,r.status,
     (s.n-1)::int AS seat,t.event_type,t.actor_index,t.roll,t.outcome
    FROM unnest($1::uuid[],$2::uuid[]) q(room_id,uid)
    JOIN game.rooms r USING(room_id)
    CROSS JOIN LATERAL jsonb_array_elements(r.seats) WITH ORDINALITY s(seat,n)
    LEFT JOIN game.turn_receipts t ON t.room_id=r.room_id AND t.revision=r.revision
    WHERE r.mode='free' AND s.seat->>'uid'=q.uid::text
      AND NOT (r.game_state ? '_free4CutoffV1') AND
      ((r.status='playing' AND r.lease_until>clock_timestamp()) OR
       (r.status='finished' AND t.event_type='roll' AND r.updated_at>clock_timestamp()-interval '30 seconds'))`,[
    entries.map(x=>x.roomId),entries.map(x=>x.uid)
  ]);
  return r.rows;
 }
 return {batch,one:async(uid,roomId)=>{
  const rows=await batch([{uid,roomId}]);return rows.length===1?rows[0]:null;
 }};
}
module.exports={enableRoomFeed,makeRoomFeedReader,MAX_OBSERVERS};
