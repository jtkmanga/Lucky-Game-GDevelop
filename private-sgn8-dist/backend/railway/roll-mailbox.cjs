'use strict';
function enableRollMailbox(){return false;} // only QA preload replaces this
function rollMailbox(pool){
 return {
  async bind(roomId,uid,generation,{queued=false}={}){
   const q=await pool.query(`WITH bindable AS MATERIALIZED (
     SELECT room_id FROM lg_p5p_game.rooms WHERE room_id=$1 AND status='playing' AND mode='free'
      AND lease_until>clock_timestamp() AND seats @> jsonb_build_array(jsonb_build_object('uid',$2::uuid::text))
      ${queued?`AND EXISTS(SELECT FROM lg_p5p_queue.seats a
       WHERE a.room_id=lg_p5p_game.rooms.room_id AND a.uid=$2 AND a.generation=$3::uuid)`:""}
     FOR KEY SHARE
    )
    INSERT INTO lg_p5p_relay.connections(room_id,uid,generation)
    SELECT room_id,$2,$3 FROM bindable
    ON CONFLICT(room_id,uid) DO UPDATE SET generation=excluded.generation
    ${queued?"WHERE lg_p5p_relay.connections.generation=excluded.generation":""}`,[roomId,uid,generation]);
   return q.rowCount===1;
  },
  async detach(roomId,uid,generation){
   await pool.query('DELETE FROM lg_p5p_relay.connections WHERE room_id=$1 AND uid=$2 AND generation=$3',[roomId,uid,generation]);
  },
  async offer(roomId,uid,generation,leaseEpoch,revision){
   const q=await pool.query(`INSERT INTO lg_p5p_relay.commands(room_id,uid,generation,owner_id,lease_epoch,revision)
    SELECT r.room_id,c.uid,c.generation,r.lease_owner,r.lease_epoch,r.revision
    FROM lg_p5p_game.rooms r JOIN lg_p5p_relay.connections c USING(room_id)
    WHERE r.room_id=$1 AND c.uid=$2 AND c.generation=$3
      AND r.lease_epoch=$4 AND r.revision=$5 AND r.status='playing' AND r.mode='free'
      AND r.lease_until>clock_timestamp()
      AND r.deadline_ms>extract(epoch FROM clock_timestamp())*1000
      AND r.seats->(r.game_state->>'current')::int->>'uid'=c.uid::text
    ON CONFLICT DO NOTHING`,[roomId,uid,generation,leaseEpoch,revision]);
   return q.rowCount===1;
  },
  async checkStartup(){
   // Fail startup before listening if the explicit shared-room migration is absent.
   await pool.query('SELECT ready_generation,ready_until FROM lg_p5p_relay.connections LIMIT 0');
  },
  async refreshStartSeats(seats){
   if(!seats.length)return;
   if(seats.length>128)throw Error('startup seat batch limit');
   // Keep the same 3s safety TTL without rewriting fresh rows on every tick.
   await pool.query(`UPDATE lg_p5p_relay.connections c
    SET ready_generation=c.generation,ready_until=clock_timestamp()+interval '3 seconds'
    FROM unnest($1::uuid[],$2::uuid[],$3::uuid[]) i(room_id,uid,generation),lg_p5p_game.rooms r
    WHERE r.room_id=i.room_id AND r.revision=0 AND r.deadline_ms IS NULL AND r.status='playing'
      AND c.room_id=i.room_id AND c.uid=i.uid AND c.generation=i.generation
      AND (c.ready_generation IS DISTINCT FROM c.generation OR c.ready_until IS NULL
        OR c.ready_until<=clock_timestamp()+interval '2 seconds')`,
    [seats.map(x=>x.roomId),seats.map(x=>x.uid),seats.map(x=>x.generation)]);
  },
  async beginClock(ownerId,pending){
   if(!pending.length)return [];
   if(pending.length>32)throw Error('startup room batch limit');
   const ids=pending.map(x=>x.id),epochs=pending.map(x=>x.leaseEpoch);
   // Don't queue behind a database row lock (or sample the start clock
   // before one). A later poll can retry without burning the first turn.
   await pool.query(`WITH candidate AS MATERIALIZED (
     SELECT r.room_id FROM lg_p5p_game.rooms r
     JOIN unnest($2::uuid[],$3::bigint[],$4::boolean[]) i(id,epoch,eligible)
       ON r.room_id=i.id AND r.lease_epoch=i.epoch
     WHERE i.eligible AND r.lease_owner=$1 AND r.lease_until>clock_timestamp()
       AND r.status='playing' AND r.revision=0 AND r.deadline_ms IS NULL AND r.mode='free'
     ORDER BY r.room_id FOR NO KEY UPDATE OF r SKIP LOCKED
   )
   UPDATE lg_p5p_game.rooms r SET
      deadline_ms=CASE WHEN r.created_at<=statement_timestamp()-interval '90 seconds' THEN NULL
        ELSE floor(extract(epoch FROM clock_timestamp())*1000)::bigint+20000 END,
      status=CASE WHEN r.created_at<=statement_timestamp()-interval '90 seconds' THEN 'closed' ELSE r.status END,
      lease_owner=CASE WHEN r.created_at<=statement_timestamp()-interval '90 seconds' THEN NULL ELSE r.lease_owner END,
      lease_until=CASE WHEN r.created_at<=statement_timestamp()-interval '90 seconds' THEN NULL ELSE r.lease_until END,
      updated_at=statement_timestamp()
    FROM candidate c
    WHERE r.room_id=c.room_id AND r.lease_until>clock_timestamp()
      AND (r.created_at<=statement_timestamp()-interval '90 seconds' OR
       (SELECT count(*) FROM lg_p5p_relay.connections m WHERE m.room_id=r.room_id
        AND m.ready_generation=m.generation AND m.ready_until>clock_timestamp()
        AND r.seats @> jsonb_build_array(jsonb_build_object('uid',m.uid::text)))=4)`,[ownerId,ids,epochs,pending.map(x=>!x.halted)]);
   // Reconcile committed outcomes even if the previous acknowledgement was
   // lost. A cancelled room may have been closed by a different listener.
   const r=await pool.query(`SELECT r.room_id,r.lease_epoch::text,r.deadline_ms::text,r.status
    FROM lg_p5p_game.rooms r JOIN unnest($2::uuid[],$3::bigint[]) i(id,epoch) ON r.room_id=i.id
    WHERE r.mode='free' AND r.revision=0 AND
      ((r.status='playing' AND r.lease_epoch=i.epoch AND r.lease_owner=$1 AND r.lease_until>clock_timestamp() AND r.deadline_ms IS NOT NULL)
       OR (r.status='closed' AND r.deadline_ms IS NULL))`,[ownerId,ids,epochs]);
   return r.rows;
  },
  async cancelForming({roomId,uid,generation}){
   // Lock the room before the exact connection. A committed first clock
   // wins over cancellation; a replaced or detached socket cannot cancel.
   const r=await pool.query(`WITH forming AS MATERIALIZED (
     SELECT room_id FROM lg_p5p_game.rooms WHERE room_id=$1 AND mode='free' AND status='playing'
       AND revision=0 AND deadline_ms IS NULL
       AND seats @> jsonb_build_array(jsonb_build_object('uid',$2::uuid::text))
     FOR UPDATE
   ), authorized AS MATERIALIZED (
     SELECT c.room_id FROM forming f JOIN lg_p5p_relay.connections c USING(room_id)
      WHERE c.uid=$2 AND c.generation=$3 FOR SHARE OF c
   )
   UPDATE lg_p5p_game.rooms r SET status='closed',lease_owner=NULL,lease_until=NULL,updated_at=statement_timestamp()
   FROM authorized a WHERE r.room_id=a.room_id`,[roomId,uid,generation]);
   return r.rowCount===1;
  },
  async prune(){
   await pool.query(`DELETE FROM lg_p5p_relay.commands
     WHERE ctid IN (SELECT ctid FROM lg_p5p_relay.commands
      WHERE queued_at<statement_timestamp()-interval '30 seconds' ORDER BY queued_at LIMIT 64)`);
  },
  async ready(ownerId){
   const q=await pool.query(`SELECT m.* FROM lg_p5p_relay.commands m
     JOIN lg_p5p_relay.connections c USING(room_id,uid,generation)
     JOIN lg_p5p_game.rooms r USING(room_id)
     WHERE m.owner_id=$1 AND r.lease_owner=m.owner_id
       AND r.lease_epoch=m.lease_epoch AND r.revision=m.revision AND r.mode='free'
       AND r.status='playing' AND r.deadline_ms>extract(epoch FROM clock_timestamp())*1000
       AND r.lease_until>clock_timestamp()
     ORDER BY m.room_id LIMIT 16`,[ownerId]);
   return q.rows;
  }
 };
}
async function lockRelay(client,{roomId,ownerId,leaseEpoch,expectedRevision,relay,actorIndex}){
 const q=await client.query(`SELECT c.uid FROM lg_p5p_relay.connections c
   JOIN lg_p5p_relay.commands m USING(room_id,uid,generation)
   JOIN lg_p5p_game.rooms r USING(room_id)
   WHERE c.room_id=$1 AND c.generation=$2 AND m.owner_id=$3 AND m.lease_epoch=$4 AND m.revision=$5
     AND r.seats->$6::int->>'uid'=c.uid::text AND r.mode='free'
     AND r.lease_owner=$3 AND r.lease_epoch=$4 AND r.revision=$5
     AND r.deadline_ms>extract(epoch FROM clock_timestamp())*1000
   FOR SHARE OF c`,[roomId,relay,ownerId,leaseEpoch,expectedRevision,actorIndex]);
 if(q.rowCount!==1)throw Object.assign(Error('Relay authorization changed'),{code:'RELAY_STALE'});
}
module.exports={enableRollMailbox,rollMailbox,lockRelay};
