'use strict';
function enableRollMailbox(){return false;} // only QA preload replaces this
function rollMailbox(pool){
 return {
  async bind(roomId,uid,generation){
   const q=await pool.query(`INSERT INTO qa_roll_relay.connections(room_id,uid,generation)
    SELECT room_id,$2,$3 FROM game.rooms WHERE room_id=$1 AND status='playing' AND mode='free'
      AND lease_until>clock_timestamp() AND seats @> jsonb_build_array(jsonb_build_object('uid',$2::uuid::text))
    ON CONFLICT(room_id,uid) DO UPDATE SET generation=excluded.generation`,[roomId,uid,generation]);
   return q.rowCount===1;
  },
  async detach(roomId,uid,generation){
   await pool.query('DELETE FROM qa_roll_relay.connections WHERE room_id=$1 AND uid=$2 AND generation=$3',[roomId,uid,generation]);
  },
  async offer(roomId,uid,generation,leaseEpoch,revision){
   const q=await pool.query(`INSERT INTO qa_roll_relay.commands(room_id,uid,generation,owner_id,lease_epoch,revision)
    SELECT r.room_id,c.uid,c.generation,r.lease_owner,r.lease_epoch,r.revision
    FROM game.rooms r JOIN qa_roll_relay.connections c USING(room_id)
    WHERE r.room_id=$1 AND c.uid=$2 AND c.generation=$3
      AND r.lease_epoch=$4 AND r.revision=$5 AND r.status='playing' AND r.mode='free'
      AND r.lease_until>clock_timestamp()
      AND r.deadline_ms>extract(epoch FROM clock_timestamp())*1000
      AND r.seats->(r.game_state->>'current')::int->>'uid'=c.uid::text
    ON CONFLICT DO NOTHING`,[roomId,uid,generation,leaseEpoch,revision]);
   return q.rowCount===1;
  },
  async prune(){
   await pool.query(`DELETE FROM qa_roll_relay.commands
     WHERE ctid IN (SELECT ctid FROM qa_roll_relay.commands
      WHERE queued_at<statement_timestamp()-interval '30 seconds' ORDER BY queued_at LIMIT 64)`);
  },
  async ready(ownerId){
   const q=await pool.query(`SELECT m.* FROM qa_roll_relay.commands m
     JOIN qa_roll_relay.connections c USING(room_id,uid,generation)
     JOIN game.rooms r USING(room_id)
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
 const q=await client.query(`SELECT c.uid FROM qa_roll_relay.connections c
   JOIN qa_roll_relay.commands m USING(room_id,uid,generation)
   JOIN game.rooms r USING(room_id)
   WHERE c.room_id=$1 AND c.generation=$2 AND m.owner_id=$3 AND m.lease_epoch=$4 AND m.revision=$5
     AND r.seats->$6::int->>'uid'=c.uid::text AND r.mode='free'
     AND r.lease_owner=$3 AND r.lease_epoch=$4 AND r.revision=$5
     AND r.deadline_ms>extract(epoch FROM clock_timestamp())*1000
   FOR SHARE OF c`,[roomId,relay,ownerId,leaseEpoch,expectedRevision,actorIndex]);
 if(q.rowCount!==1)throw Object.assign(Error('Relay authorization changed'),{code:'RELAY_STALE'});
}
module.exports={enableRollMailbox,rollMailbox,lockRelay};
