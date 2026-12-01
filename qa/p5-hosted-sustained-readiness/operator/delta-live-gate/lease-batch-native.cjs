'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const path=require('node:path');
const {Pool}=require('pg');
const {createRoomLeaseStore}=require(path.join(process.env.LUCKY_LOCAL_RUNTIME,'backend/supabase/room-lease-store.cjs'));
const password=process.env.LUCKY_BATCH_TEST_PASSWORD;
assert.match(password,/^[a-f0-9]{48}$/);
const pool=new Pool({host:'127.0.0.1',port:55830,user:'lease_qa',database:'postgres',password,max:2,statement_timeout:1500});
const lease=createRoomLeaseStore(pool),e=2,owner=randomUUID(),other=randomUUID();
async function main(){
 const now=(await pool.query('SELECT CURRENT_TIMESTAMP')).rows[0].current_timestamp.getTime();
 await pool.query(`CREATE SCHEMA lg_p5p_game;
 CREATE TABLE lg_p5p_game.rooms(room_id uuid PRIMARY KEY,lease_owner uuid,lease_epoch bigint,lease_until timestamptz,status text)`);
 async function room(o=owner,epoch=e,until=10000,status='playing'){
  const id=randomUUID();
  await pool.query('INSERT INTO lg_p5p_game.rooms VALUES ($1,$2,$3,$4,$5)',[id,o,epoch,new Date(now+until),status]);
  return id;
 }
 const ok=await room(),locked=await room(),stale=await room(),stolen=await room(other),expired=await room(owner,e,-1000),
       finished=await room(owner,e,10000,'finished');
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query('SELECT room_id FROM lg_p5p_game.rooms WHERE room_id=$1 FOR UPDATE',[locked]);
  const out=await lease.renewBatch(owner,[{id:ok,epoch:e},{id:locked,epoch:e},{id:stale,epoch:e-1},{id:stolen,epoch:e},{id:expired,epoch:e},{id:finished,epoch:e}]);
  assert.deepEqual(out,new Set([ok]));
  const check=await pool.query('SELECT room_id FROM lg_p5p_game.rooms WHERE lease_until>$1',[new Date(now+20000)]);
  assert.deepEqual(check.rows.map(x=>x.room_id),[ok]);
  await c.query('ROLLBACK');
 }finally{c.release();}
 assert.deepEqual(await lease.renewBatch(owner,[{id:locked,epoch:e}]),new Set([locked]));
 await assert.rejects(lease.renewBatch(owner,[{id:ok,epoch:e},{id:ok,epoch:e}]),/Duplicate/);
 console.log(JSON.stringify({local:true,validated:'live owner renew; skip lock; prior epoch; other owner; expired; finished; retry; duplicate guard',pass:true}));
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>pool.end());
