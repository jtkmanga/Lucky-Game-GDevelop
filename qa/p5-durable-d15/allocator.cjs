'use strict';
const Rules=require('../../backend/railway/multi-board-rules.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function id(x){if(typeof x!=='string'||!UUID.test(x))throw Error('invalid UUID');return x.toLowerCase();}
function mode(x){if(x!=='free'&&x!=='vip')throw Error('invalid mode');return x;}
async function withTx(pool,fn){
 const c=await pool.connect();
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
function allocator(pool,owner){
 owner=id(owner);
 return {
  async register(uid,kind,generation){
   uid=id(uid);kind=mode(kind);generation=id(generation);
   return withTx(pool,async c=>{
    await lock(c);
    // Fail safe for a durable room previously created without this queue.
    const prior=await c.query(`SELECT room_id FROM game.rooms
     WHERE status='playing' AND seats @> jsonb_build_array(jsonb_build_object('uid',$1::text)) LIMIT 2`,[uid]);
    if(prior.rowCount>1)throw Error('multiple active rooms; operator reconciliation required');
    if(prior.rowCount)return {state:'assigned',roomId:prior.rows[0].room_id};
    await c.query('DELETE FROM qa_durable_match.seats WHERE uid=$1',[uid]);
    const keep=await c.query(`UPDATE qa_durable_match.waiting SET generation=$3,expires_at=clock_timestamp()+interval '30 seconds'
     WHERE uid=$1 AND mode=$2 AND expires_at>clock_timestamp()`,[uid,kind,generation]);
    if(!keep.rowCount){
     await c.query('DELETE FROM qa_durable_match.waiting WHERE uid=$1',[uid]);
     await c.query("INSERT INTO qa_durable_match.waiting(uid,mode,generation,expires_at) VALUES($1,$2,$3,clock_timestamp()+interval '30 seconds')",[uid,kind,generation]);
    }
    return {state:'waiting'};
   });
  },
  async cancel(uid,generation){
   uid=id(uid);generation=id(generation);
   return withTx(pool,async c=>{
    await lock(c);
    return (await c.query('DELETE FROM qa_durable_match.waiting WHERE uid=$1 AND generation=$2',[uid,generation])).rowCount===1;
   });
  },
  async allocate(kind,roomId){
   kind=mode(kind);roomId=id(roomId);
   return withTx(pool,async c=>{
    await lock(c);
    const replay=await c.query('SELECT mode,lease_owner FROM game.rooms WHERE room_id=$1',[roomId]);
    if(replay.rowCount){
     if(replay.rows[0].mode!==kind||replay.rows[0].lease_owner!==owner)throw Error('room id belongs to another allocation');
     return {roomId,replay:true};
    }
    const count=kind==='free'?4:2;
    const head=await c.query(`SELECT q.uid,p.display_name AS name FROM qa_durable_match.waiting q
     JOIN game.players p USING(uid) WHERE q.mode=$1 AND q.expires_at>clock_timestamp()
       ORDER BY q.position LIMIT $2`,[kind,count]);
    if(head.rowCount!==count)return null;
    const uids=head.rows.map(row=>row.uid);
    if(kind==='vip'){
     // Hold row locks until the room commits, serializing with an entitlement
     // change. Revalidate expiry with the DB clock after the locks are held.
     const gate=await c.query('SELECT game.lock_vip_pair($1,$2) AS admitted',uids);
     if(gate.rows[0]?.admitted!==true){
      // Only eject seats presently invalid; a transient mismatch never commits.
      await c.query(`DELETE FROM qa_durable_match.waiting q WHERE uid=ANY($1::uuid[])
        AND NOT EXISTS (SELECT 1 FROM game.vip_entitlements e
        WHERE e.uid=q.uid AND e.status='active' AND isfinite(e.expires_at) AND e.expires_at>clock_timestamp())`,[uids]);
      return null;
     }
    }
    const game=Rules.create(head.rows.map(row=>row.name),kind);
    const inserted=await c.query(`INSERT INTO game.rooms(room_id,mode,seats,game_state,deadline_ms,status,lease_owner,lease_epoch,lease_until)
      SELECT $1,$2,$3::jsonb,$4::jsonb,
       (extract(epoch FROM statement_timestamp())*1000)::bigint+20000,'playing',$5,1,statement_timestamp()+interval '30 seconds'
      WHERE (SELECT count(*) FROM qa_durable_match.waiting
              WHERE uid=ANY($6::uuid[]) AND mode=$2 AND expires_at>statement_timestamp())=$7
        AND ($2<>'vip' OR (SELECT count(*) FROM game.vip_entitlements
              WHERE uid=ANY($6::uuid[]) AND status='active' AND isfinite(expires_at) AND expires_at>statement_timestamp())=$7)
        AND NOT EXISTS (SELECT 1 FROM game.rooms r, unnest($6::uuid[]) u(uid)
              WHERE r.status='playing' AND r.seats @> jsonb_build_array(jsonb_build_object('uid',u.uid::text)))`,
     [roomId,kind,JSON.stringify(head.rows),JSON.stringify(game),owner,uids,count]);
    if(!inserted.rowCount)return null;
    const seats=await c.query(`INSERT INTO qa_durable_match.seats(uid,room_id,seat)
       SELECT uid,$1,(i-1)::smallint FROM unnest($2::uuid[]) WITH ORDINALITY u(uid,i)`,[roomId,uids]);
    const removed=await c.query('DELETE FROM qa_durable_match.waiting WHERE uid=ANY($1::uuid[])',[uids]);
    if(seats.rowCount!==count||removed.rowCount!==count)throw Error('incomplete room transaction');
    return {roomId,replay:false};
   });
  },
  // Caller supplies a verified UID, never a UID copied from a client packet.
  async route(uid){
   uid=id(uid);
   const r=await pool.query(`SELECT r.room_id,r.lease_owner,r.lease_epoch::text,s.seat FROM qa_durable_match.seats s
    JOIN game.rooms r USING(room_id) WHERE s.uid=$1 AND r.status='playing'
      AND r.lease_until>clock_timestamp()`,[uid]);
   return r.rows[0]??null;
  },
  async ownerSnapshot(uid,roomId,epoch){
   uid=id(uid);roomId=id(roomId);
   if(typeof epoch!=='string'||!/^[1-9][0-9]{0,18}$/.test(epoch))throw Error('invalid epoch');
   const r=await pool.query(`SELECT r.room_id,r.mode,r.revision::text,r.game_state,r.deadline_ms,s.seat
    FROM qa_durable_match.seats s JOIN game.rooms r USING(room_id)
    WHERE s.uid=$1 AND s.room_id=$2 AND r.lease_epoch::text=$3
    AND r.lease_owner=$4 AND r.status='playing' AND r.lease_until>clock_timestamp()`,[uid,roomId,epoch,owner]);
   return r.rows[0]??null;
  }
 };
}
module.exports={allocator};
