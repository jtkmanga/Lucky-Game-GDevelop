'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {randomUUID,randomBytes}=require('node:crypto');
const {Client,Pool}=require('pg');
const root=path.resolve(process.env.LUCKY_LOCAL_RUNTIME);
const {run,role}=require(path.join(root,'compiled-run.json'));
const {render}=require(path.join(process.env.LUCKY_LOCAL_CATALOG,'render-catalog.cjs'));
const {allocator}=require(path.join(root,'backend/railway/shared-free-queue.cjs'));
const dsn=new URL('postgresql://lucky_catalog_operator@127.0.0.1:'+process.env.LUCKY_LOCAL_FIRST_PORT+'/lucky_catalog_qa');
dsn.password=process.env.LUCKY_LOCAL_OPERATOR_PW;
const op=new Client({connectionString:dsn.href});
const ids=Array.from({length:5000},()=>randomUUID()), gens=Array.from({length:4},()=>randomUUID());
let pool,batches=0;
async function runTest(){
 await op.connect();
 await op.query(render({run,ref:'tpwmcozkzlvolehozzri',db:'lucky_catalog_qa',uids:ids},'prepare').sql);
 await op.query("INSERT INTO lg_p5p_game.players(uid,display_name,name_key) SELECT u, 'QA '||i, 'qa '||i FROM unnest($1::uuid[]) WITH ORDINALITY AS t(u,i)",[ids.slice(0,4)]);
 const {rows:[{expiry}]}=await op.query('SELECT expiry FROM lg_p5p_scope.marker');
 const secret=randomBytes(32).toString('hex');
 await op.query(`ALTER ROLE ${role} LOGIN PASSWORD '${secret}' VALID UNTIL '${expiry.toISOString()}'`);
 dsn.username=role;dsn.password=secret;
 pool=new Pool({connectionString:dsn.href,max:2,connectionTimeoutMillis:1200,statement_timeout:1500});
 const counted={connect(){batches++;return pool.connect();},query(...xs){return pool.query(...xs);}};
 const queue=allocator(counted,randomUUID());
 const register=(i,g=gens[i])=>queue.register(ids[i],'free',g);
 const rows=async()=> (await op.query('SELECT uid,position,generation FROM lg_p5p_queue.waiting ORDER BY position')).rows;
 await op.query('BEGIN');await op.query('SELECT pg_advisory_xact_lock(451750,5201)');
 try{
  const begin=performance.now();
  assert.deepEqual(await Promise.all(gens.map((_,i)=>register(i))),gens.map(()=>({deferred:true})));
  assert.equal(batches,1);assert.deepEqual(await rows(),[]);
  assert.ok(performance.now()-begin<1200);
 }finally{await op.query('ROLLBACK');}
 assert.deepEqual(await Promise.all(gens.map((_,i)=>register(i))),gens.map(()=>({state:'waiting'})));
 assert.equal(batches,2);
 const before=await rows();assert.deepEqual(before.map(x=>x.uid),ids.slice(0,4));
 const newer=randomUUID();await register(0,newer);const after=await rows();
 assert.equal(after[0].position,before[0].position);assert.equal(after[0].generation,newer);
 assert.equal(await queue.cancel(ids[0],gens[0]),false);
 await op.query("UPDATE lg_p5p_queue.waiting SET expires_at=clock_timestamp()-interval '1 second' WHERE uid=$1",[ids[1]]);
 await register(1,randomUUID());assert.deepEqual((await rows()).map(x=>x.uid),[ids[0],ids[2],ids[3],ids[1]]);
 const roomId=randomUUID();const a=await queue.allocate('free',roomId);
 assert.equal(a.roomId,roomId);
 assert.deepEqual(await register(0,randomUUID()),{state:'assigned',roomId});
 assert.deepEqual(await rows(),[]);
 console.log(JSON.stringify({pass:true,registeredInOneTx:4,guardDeferred:true,noWriteWhileLocked:true,
  fifo:true,replacementKeepsPosition:true,expiredGoesToTail:true,oldCancelRejected:true,assignedRoomPreserved:true}));
}
runTest().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{if(pool)await pool.end();await op.end();});
