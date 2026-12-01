'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),{randomUUID,randomBytes}=require('node:crypto'),{Client}=require('pg');
const root=process.env.LUCKY_LOCAL_RUNTIME;
const {run,role}=require(path.join(root,'compiled-run.json'));
const {render}=require(path.join(process.env.LUCKY_LOCAL_CATALOG,'render-catalog.cjs'));
const {SQL:old}=require(path.join(root,'backend/supabase/resume-lookup.cjs'));
const after=require('../roster-query.cjs').SQL;
const u=new URL('postgresql://lucky_catalog_operator@127.0.0.1:'+process.env.LUCKY_LOCAL_FIRST_PORT+'/lucky_catalog_qa');
u.password=process.env.LUCKY_LOCAL_OPERATOR_PW;
const op=new Client({connectionString:u.href}),ids=Array.from({length:5000},()=>randomUUID());let writer;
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
 const mixed=[...ids.slice(0,3),...ids.slice(4400,4413)];
 const cmp=async(args)=>{
  const norm=x=>x.rows.sort((a,b)=>a.uid.localeCompare(b.uid));
  const expected=norm(await writer.query(old,[args]));
  assert.deepEqual(norm(await writer.query(after,[args])),expected);
  const out={};
  for(const [name,sql] of [['before',old],['after',after]]){
   const x=(await writer.query('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) '+sql,[args])).rows[0]['QUERY PLAN'][0];
   out[name]={executionMs:x['Execution Time'],sharedHits:x.Plan['Shared Hit Blocks'],nodes:flat(x.Plan)};
  }
  return out;
 };
 const onlyMiss=ids.slice(4415,4447);
 const a=await cmp(mixed),b=await cmp(onlyMiss);
 console.log(JSON.stringify({pass:true,scopeRooms:roomIds.length,mixed:a,miss32:b}));
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{if(writer)await writer.end();await op.end();});
