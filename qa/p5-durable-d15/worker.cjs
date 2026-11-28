// Test worker, reachable only over the parent process IPC channel.
'use strict';
const {Pool}=require('pg');
const {allocator}=require('./allocator.cjs');
const {createRoomLeaseStore}=require('../../backend/supabase/room-lease-store.cjs');
if(!process.send)throw Error('QA IPC required');
const db=new URL(process.env.LUCKY_QA_WORKER_URL);
if(db.hostname!=='127.0.0.1'||db.pathname!=='/lucky_queue_qa')throw Error('Disposable loopback database required');
const pool=new Pool({connectionString:db.toString(),max:2});
const owner=process.env.LUCKY_QA_OWNER;
const a=allocator(pool,owner);
const leases=createRoomLeaseStore(pool);
// Simulate a lost client-side acknowledgement *after* the real backend
// COMMIT. This is test-only; no fabricated database snapshot or room insert.
const loseAckPool={connect:async()=>{
 const c=await pool.connect();
 return {release:discard=>c.release(discard),query:async(...args)=>{
  const r=await c.query(...args);
  if(args[0]==='COMMIT')throw Error('fixture lost commit acknowledgement');
  return r;
 }};
}};
const ops={...a,lostAckAllocate:(mode,room)=>allocator(loseAckPool,owner).allocate(mode,room),
 claim:room=>leases.acquire(room,owner,30),identity:async()=>(
 await pool.query(`SELECT current_user AS role,session_user AS login,
  has_column_privilege(current_user,'game.vip_entitlements','updated_at','UPDATE') AS vip_write,
  has_schema_privilege('anon','qa_durable_match','USAGE') AS browser_queue`)).rows[0]};
process.on('message',async({seq,op,args})=>{
 try{
  if(op==='stop'){await pool.end();process.disconnect();return;}
  if(!Object.hasOwn(ops,op))throw Error('unknown test operation');
  process.send({seq,value:await ops[op](...args)});
 }catch(e){process.send({seq,error:e.code??e.message});}
});
