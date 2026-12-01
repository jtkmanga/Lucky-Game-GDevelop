'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),{randomUUID,randomBytes}=require('node:crypto'),{Client,Pool}=require('pg');
const root=process.env.LUCKY_LOCAL_RUNTIME;
const {run,role}=require(path.join(root,'compiled-run.json'));
const {render}=require(path.join(process.env.LUCKY_LOCAL_CATALOG,'render-catalog.cjs'));
const {allocator:legacy}=require(path.join(root,'backend/railway/shared-free-queue.cjs'));
const {allocator:fast}=require(path.join(process.env.LUCKY_REG_FAST_RUNTIME,'backend/railway/shared-free-queue.cjs'));
const u=new URL('postgresql://lucky_catalog_operator@127.0.0.1:'+process.env.LUCKY_LOCAL_FIRST_PORT+'/lucky_catalog_qa');
u.password=process.env.LUCKY_LOCAL_OPERATOR_PW;
const op=new Client({connectionString:u.href}),ids=Array.from({length:5000},()=>randomUUID());let writer,pool;
function flat(p){return [{type:p['Node Type'],index:p['Index Name'],loops:p['Actual Loops'],filtered:p['Rows Removed by Filter']},...(p.Plans??[]).flatMap(flat)];}
async function main(){
 await op.connect();
 await op.query(render({run,ref:'tpwmcozkzlvolehozzri',db:'lucky_catalog_qa',uids:ids},'prepare').sql);
 const {rows:[{expiry}]}=await op.query('SELECT expiry FROM lg_p5p_scope.marker');
 const pwd=randomBytes(32).toString('hex');
 await op.query(`ALTER ROLE ${role} LOGIN PASSWORD '${pwd}' VALID UNTIL '${expiry.toISOString()}'`);
 u.username=role;u.password=pwd;
 writer=new Client({connectionString:u.href,statement_timeout:20000});await writer.connect();
 const roomIds=Array.from({length:1100},()=>randomUUID());
 for(let i=0;i<roomIds.length;i+=50){
  const json=roomIds.slice(i,i+50).map((room_id,j)=>({room_id,seats:ids.slice((i+j)*4,(i+j+1)*4).map(uid=>({uid}))}));
  await writer.query(`INSERT INTO lg_p5p_game.rooms(room_id,mode,seats,game_state,status)
   SELECT room_id,'free',seats,'{}','playing' FROM jsonb_to_recordset($1::jsonb) AS t(room_id uuid,seats jsonb)`,[JSON.stringify(json)]);
 }
 await op.query('ANALYZE lg_p5p_game.rooms');
 const joining=ids.slice(4410,4442);
 await op.query(`INSERT INTO lg_p5p_game.players(uid,display_name,name_key)
  SELECT id,'QA '||ord,'qa '||ord FROM unnest($1::uuid[]) WITH ORDINALITY AS t(id,ord)`,[joining]);
 pool=new Pool({connectionString:u.href,max:2,connectionTimeoutMillis:1200,statement_timeout:1500});
 const measure=async(build,start)=>{
  const queue=build(pool,randomUUID()),uids=joining.slice(start,start+16),gens=uids.map(()=>randomUUID());
  const t=performance.now();
  const rows=await Promise.all(uids.map((uid,i)=>queue.register(uid,'free',gens[i])));
  assert.deepEqual(rows,uids.map(()=>({state:'waiting'})));
  const elapsed=performance.now()-t;
  const actual=(await op.query('SELECT uid,generation FROM lg_p5p_queue.waiting WHERE uid=ANY($1::uuid[]) ORDER BY position',[uids])).rows;
  assert.deepEqual(actual,uids.map((uid,i)=>({uid,generation:gens[i]})));
  return Math.round(elapsed*10)/10;
 };
 const before=await measure(legacy,0),after=await measure(fast,16);
 console.log(JSON.stringify({pass:true,scopedRooms:1100,batchSize:16,beforeMs:before,afterMs:after,confirmedFifo:32}));
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{if(pool)await pool.end();if(writer)await writer.end();await op.end();});
