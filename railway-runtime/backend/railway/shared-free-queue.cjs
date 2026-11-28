'use strict';
const Rules=require('./multi-board-rules.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function id(x){if(typeof x!=='string'||!UUID.test(x))throw Error('invalid UUID');return x.toLowerCase();}
function mode(x){if(x!=='free')throw Error('Experimental shared queue is Free4 only');return x;}
async function withTx(pool,fn,probe=null,phase=null){
 const c=await (probe&&phase?probe.span(phase,()=>pool.connect()):pool.connect());
 let good=false,committing=false;
 try{
  await c.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  await c.query("SET LOCAL lock_timeout = '2s'; SET LOCAL statement_timeout = '4s'");
  const r=await fn(c);
  committing=true;
  const result=await c.query('COMMIT');
  if(result.command!=='COMMIT')throw Error('commit not confirmed');
  good=true;
  return r;
 }catch(e){
  if(committing)throw Object.assign(Error('Outcome unknown; reconcile by verified UID before retry',{cause:e}),{code:'MATCH_OUTCOME_UNKNOWN'});
  try{good=(await c.query('ROLLBACK')).command==='ROLLBACK';}catch{}
  throw e;
 }finally{c.release(!good);}
}
async function lock(c){await c.query('SELECT pg_advisory_xact_lock(451750,1282)');}
async function tryLock(c){
 return (await c.query('SELECT pg_try_advisory_xact_lock(451750,1282) AS acquired')).rows[0]?.acquired===true;
}
function allocator(pool,owner,scope=null,probe=null){
 owner=id(owner);
 return {
  async register(uid,kind,generation){
   uid=id(uid);kind=mode(kind);generation=id(generation);
   return withTx(pool,async c=>{
    await (probe?probe.span('register_lock',()=>lock(c)):lock(c));
    // One round trip under the advisory lock. A resumable room fences all
    // writes. An expired registration gets a new FIFO position; an active
    // replacement keeps its position and only changes generation/expiry.
    const result=await c.query(`WITH prior AS MATERIALIZED (
     SELECT room_id FROM game.rooms WHERE status='playing'
      AND seats @> jsonb_build_array(jsonb_build_object('uid',$1::uuid::text)) LIMIT 2
    ), clear_stale_seat AS (
     DELETE FROM qa_durable_match.seats WHERE uid=$1 AND NOT EXISTS(SELECT FROM prior)
    ), queue_keep AS (
     UPDATE qa_durable_match.waiting w
     SET generation=$3,expires_at=statement_timestamp()+interval '30 seconds'
     WHERE w.uid=$1 AND w.mode=$2 AND w.expires_at>statement_timestamp() AND NOT EXISTS(SELECT FROM prior)
     RETURNING uid
    ), queue_upsert AS (
     INSERT INTO qa_durable_match.waiting(uid,mode,generation,expires_at)
     SELECT $1,$2,$3,statement_timestamp()+interval '30 seconds'
     WHERE NOT EXISTS(SELECT FROM prior) AND NOT EXISTS(SELECT FROM queue_keep)
     ON CONFLICT(uid) DO UPDATE SET mode=excluded.mode,generation=excluded.generation,
       expires_at=excluded.expires_at,position=DEFAULT
     RETURNING uid
    )
    SELECT (SELECT count(*)::int FROM prior) AS prior_count,
     (SELECT room_id FROM prior LIMIT 1) AS room_id,
     (EXISTS(SELECT FROM queue_keep) OR EXISTS(SELECT FROM queue_upsert)) AS queued`,[uid,kind,generation]);
    const row=result.rows[0];
    if(row.prior_count>1)throw Error('multiple active rooms; operator reconciliation required');
    if(row.prior_count===1)return {state:'assigned',roomId:row.room_id};
    if(!row.queued)throw Error('registration not confirmed');
    return {state:'waiting'};
   },probe,'register_checkout');
  },
  async cancel(uid,generation){
   uid=id(uid);generation=id(generation);
   return withTx(pool,async c=>{
    await lock(c);
    return (await c.query('DELETE FROM qa_durable_match.waiting WHERE uid=$1 AND generation=$2',[uid,generation])).rowCount===1;
   });
  },
  async cancelIntent(uid,generation){
   uid=id(uid);generation=id(generation);
   return withTx(pool,async c=>{
    await lock(c); // serialize with queue removal and seat allocation
    const removed=await c.query('DELETE FROM qa_durable_match.waiting WHERE uid=$1 AND generation=$2',[uid,generation]);
    if(removed.rowCount)return true;
    const assigned=await c.query(`SELECT r.room_id,r.status
      FROM qa_durable_match.seats s JOIN game.rooms r USING(room_id)
      WHERE s.uid=$1 AND s.generation=$2 AND r.mode='free'
       AND r.revision=0 AND r.deadline_ms IS NULL AND r.status IN ('playing','closed')
       AND r.seats->s.seat::int->>'uid'=s.uid::text
      FOR UPDATE OF r`,[uid,generation]);
    if(!assigned.rowCount)return false;
    const room=assigned.rows[0];
    if(room.status==='closed')return true; // idempotent after ambiguous COMMIT
    // A resumed or replaced socket may have bound while this transaction
    // waited for the row. Read its generation with a fresh statement, under
    // the same room lock used to exclude new bindings.
    const closed=await c.query(`UPDATE game.rooms r
      SET status='closed',lease_owner=NULL,lease_until=NULL,updated_at=clock_timestamp()
      WHERE r.room_id=$1 AND r.status='playing' AND r.revision=0 AND r.deadline_ms IS NULL
       AND NOT EXISTS(SELECT FROM qa_roll_relay.connections b
        WHERE b.room_id=r.room_id AND b.uid=$2 AND b.generation<>$3)`,[room.room_id,uid,generation]);
    return closed.rowCount===1;
   });
  },
  async allocate(kind,roomId){
   kind=mode(kind);roomId=id(roomId);
   if(scope&&roomId!==scope.roomId)throw Error('P5_SCOPE_WRONG_ROOM');
   return withTx(pool,async c=>{
    if(!await tryLock(c))return {deferred:true};
    // A single snapshot for replay detection and the FIFO head. The advisory
    // lock still serializes allocation against queue registration/cancellation.
    const count=4;
    const picked=await c.query(`WITH replay AS MATERIALIZED (
      SELECT mode,lease_owner FROM game.rooms WHERE room_id=$1
    ), head AS (
      SELECT q.uid,p.display_name AS name,q.generation,q.position FROM qa_durable_match.waiting q
      JOIN game.players p USING(uid) WHERE q.mode=$2 AND q.expires_at>clock_timestamp()
      AND NOT EXISTS(SELECT FROM replay) ORDER BY q.position LIMIT $3
    )
    SELECT (SELECT row_to_json(replay) FROM replay) AS replay,
     COALESCE((SELECT jsonb_agg(to_jsonb(head)-'position' ORDER BY position) FROM head),'[]') AS head`,
     [roomId,kind,count]);
    const {replay,head}=picked.rows[0];
    if(replay){
     if(replay.mode!==kind||(!scope&&replay.lease_owner!==owner))throw Error('room id belongs to another allocation');
     return {roomId,replay:true};
    }
    if(head.length!==count)return null;
    const uids=head.map(row=>row.uid);
    const game=Rules.create(head.map(row=>row.name),kind);
    if(scope){game.gift=89;Rules.assertRoomBoard(game);}
    // Keep the room insert in an earlier statement: the seat's writer RLS
    // independently reads the parent to validate its exact UID and slot.
    const inserted=await c.query(`INSERT INTO game.rooms(room_id,mode,seats,game_state,deadline_ms,status,lease_owner,lease_epoch,lease_until)
      SELECT $1,$2,$3::jsonb,$4::jsonb,
       NULL,'playing',$5,1,statement_timestamp()+interval '30 seconds'
      WHERE (SELECT count(*) FROM qa_durable_match.waiting
              WHERE uid=ANY($6::uuid[]) AND mode=$2 AND expires_at>statement_timestamp())=$7
        AND NOT EXISTS (SELECT 1 FROM game.rooms r, unnest($6::uuid[]) u(uid)
              WHERE r.status='playing' AND r.seats @> jsonb_build_array(jsonb_build_object('uid',u.uid::text)))`,
     [roomId,kind,JSON.stringify(head.map(({uid,name})=>({uid,name}))),JSON.stringify(game),owner,uids,count]);
    if(!inserted.rowCount)return null;
    // Remove only queue rows whose exact seats were inserted. The count
    // guards still roll back every write, including the earlier room insert.
    const saved=await c.query(`WITH seats AS (
      INSERT INTO qa_durable_match.seats(uid,room_id,seat,generation)
      SELECT uid,$1,(i-1)::smallint,generation FROM unnest($2::uuid[],$3::uuid[]) WITH ORDINALITY u(uid,generation,i)
      RETURNING uid
    ), removed AS (
      DELETE FROM qa_durable_match.waiting w USING seats s WHERE w.uid=s.uid RETURNING w.uid
    )
    SELECT (SELECT count(*)::int FROM seats) AS seats,(SELECT count(*)::int FROM removed) AS removed`,
     [roomId,uids,head.map(x=>x.generation)]);
    const row=saved.rows[0];
    if(row.seats!==count||row.removed!==count)throw Error('incomplete room transaction');
    return {roomId,replay:false};
   },probe,'allocate_checkout');
  },
  // Fresh entries and durable seats only need a read. Near expiry, renew
  // in the existing serialized path, with the same UID/generation fence.
  async watch(interests){
   if(!Array.isArray(interests)||interests.length>64)throw Error('Queue watch bound exceeded');
   if(!interests.length)return [];
   const args=[interests.map(x=>id(x.uid)),interests.map(x=>id(x.generation))];
   const current=await pool.query(`WITH wanted AS (
     SELECT * FROM unnest($1::uuid[],$2::uuid[]) z(uid,generation)
    )
    SELECT x.uid,w.uid IS NOT NULL AS waiting,r.room_id,r.status AS room_status,
      COALESCE(w.expires_at<=statement_timestamp()+interval '10 seconds',false) AS renew
    FROM wanted x LEFT JOIN qa_durable_match.waiting w
      ON w.uid=x.uid AND w.generation=x.generation AND w.expires_at>statement_timestamp()
    LEFT JOIN qa_durable_match.seats s ON s.uid=x.uid AND s.generation=x.generation
    LEFT JOIN game.rooms r ON r.room_id=s.room_id AND r.mode='free' AND (r.status='playing' OR (r.status='closed' AND r.revision=0 AND r.deadline_ms IS NULL))`,args);
   // Never replace a snapshot with an empty result on a deferred renewal.
   if(!current.rows.some(row=>row.renew))
    return current.rows.map(({renew,...row})=>row);
   return withTx(pool,async c=>{
   if(!await tryLock(c))return null;
   const result=await c.query(`WITH wanted AS (
     SELECT * FROM unnest($1::uuid[],$2::uuid[]) z(uid,generation)
    ), keep AS (
     UPDATE qa_durable_match.waiting w SET expires_at=statement_timestamp()+interval '30 seconds'
     FROM wanted x WHERE w.uid=x.uid AND w.generation=x.generation
       AND w.expires_at>statement_timestamp()
       AND w.expires_at<=statement_timestamp()+interval '10 seconds'
     RETURNING w.uid
    )
    SELECT x.uid,(k.uid IS NOT NULL OR w.uid IS NOT NULL) AS waiting,r.room_id,r.status AS room_status
    FROM wanted x LEFT JOIN keep k USING(uid)
    LEFT JOIN qa_durable_match.waiting w ON w.uid=x.uid AND w.generation=x.generation AND w.expires_at>statement_timestamp()
    LEFT JOIN qa_durable_match.seats s ON s.uid=x.uid AND s.generation=x.generation
    LEFT JOIN game.rooms r ON r.room_id=s.room_id AND r.mode='free' AND (r.status='playing' OR (r.status='closed' AND r.revision=0 AND r.deadline_ms IS NULL))`,
    args);
   return result.rows;
   });
  },
  async prune(){
   await withTx(pool,async c=>{
   if(!await tryLock(c))return;
   await c.query(`DELETE FROM qa_durable_match.waiting
    WHERE ctid IN(SELECT ctid FROM qa_durable_match.waiting WHERE expires_at<=statement_timestamp()
       ORDER BY expires_at LIMIT 64)`);
   });
  }
 };
}
function enableSharedQueue(){return false;} // overridden only by disposable QA preload
module.exports={allocator,enableSharedQueue};
