from pathlib import Path
import sys
p=Path(sys.argv[1])/'backend/railway/remote-room-feed.cjs'
s=p.read_text()
def repl(a,b):
 global s
 if s.count(a)!=1:raise ValueError(a)
 s=s.replace(a,b)
repl('pool.query(`SELECT q.request_slot::int AS request_slot,','pool.query(`WITH eligible AS (SELECT q.request_slot::int AS request_slot,r.room_id AS grouping_room,')
a="t.event_type='roll' AND r.updated_at>clock_timestamp()-interval '30 seconds'))`,["
repl(a,"""t.event_type='roll' AND r.updated_at>clock_timestamp()-interval '30 seconds'))),
    assigned AS (
     SELECT *,min(request_slot) FILTER (WHERE game_state IS NOT NULL)
       OVER (PARTITION BY grouping_room,revision,lease_epoch) AS leader
     FROM eligible
    )
    SELECT request_slot,recoverable,revision,lease_epoch,
      CASE WHEN request_slot=leader THEN game_state END AS game_state,
      CASE WHEN game_state IS NOT NULL THEN leader END AS state_slot,
      deadline_ms,status,current_actor,sample_ms,pulse_ms,pulse_left,seat,event_type,actor_index,roll,
      CASE WHEN request_slot=leader THEN outcome END AS outcome
    FROM assigned`,[""")
a="""  const seen=new Set();
  return r.rows.map(({request_slot,...row})=>{
   if(!Number.isInteger(request_slot)||request_slot<1||request_slot>entries.length||seen.has(request_slot))
    throw Error('invalid room feed request slot');
   seen.add(request_slot);
   const input=entries[request_slot-1];
   return {...row,subscriber_uid:input.uid,room_id:input.roomId};
  });"""
repl(a,"""  const bySlot=new Map();
  for(const row of r.rows){
   const k=row.request_slot;
   if(!Number.isInteger(k)||k<1||k>entries.length||bySlot.has(k))
    throw Error('invalid room feed request slot');
   bySlot.set(k,row);
  }
  // The map lives only for this validated SQL response. Never reuse proof
  // across queries, users or leases; DB owns membership and revision fences.
  return r.rows.map(({request_slot,state_slot,...row})=>{
   const input=entries[request_slot-1];
   if(state_slot!==null){
    const leader=bySlot.get(state_slot);
    if(!leader?.game_state||leader.state_slot!==state_slot||
       entries[state_slot-1]?.roomId!==input.roomId||leader.revision!==row.revision||
       leader.lease_epoch!==row.lease_epoch)
     throw Error('invalid room feed shared state');
    row.game_state=leader.game_state;
    row.outcome=leader.outcome;
   }else if(row.game_state!==null)throw Error('invalid room feed state without slot');
   return {...row,subscriber_uid:input.uid,room_id:input.roomId};
  });""")
p.write_text(s)
