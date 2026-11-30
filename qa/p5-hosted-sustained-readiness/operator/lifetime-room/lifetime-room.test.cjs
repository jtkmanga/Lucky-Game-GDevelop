'use strict';
const assert=require('node:assert/strict'),{test}=require('node:test'),{Client}=require('pg');
const {randomUUID,randomBytes}=require('node:crypto'),{setTimeout:sleep}=require('node:timers/promises');
const {render}=require('../catalog/render-catalog.cjs');
const url=new URL(process.env.LUCKY_CATALOG_OPERATOR_URL);
assert.equal(url.hostname,'127.0.0.1');assert.equal(url.pathname,'/lucky_catalog_qa');
assert.equal(url.username,'lucky_catalog_operator');
test('lifetime room slot serializes distinct rematches and rolls back atomically', {timeout:20000},async t=>{
 const op=new Client({connectionString:url.href});await op.connect();t.after(()=>op.end());
 const run=randomUUID(),roster=Array.from({length:100},()=>randomUUID());
 const {sql,role}=render({run,ref:'tpwmcozkzlvolehozzri',db:'lucky_catalog_qa',uids:roster},'prepare');
 await op.query(sql);
 const pass=randomBytes(20).toString('hex');await op.query("ALTER ROLE "+role+" LOGIN PASSWORD '"+pass+"'");
 const dsn=new URL(url.href);dsn.username=role;dsn.password=pass;
 const a=new Client({connectionString:dsn.href}),b=new Client({connectionString:dsn.href});
 await Promise.all([a.connect(),b.connect()]);t.after(async()=>{await a.end();await b.end();});
 async function add(client,group,id=randomUUID()){
  const seats=roster.slice(group*4,group*4+4).map(uid=>({uid}));
  await client.query("INSERT INTO lg_p5p_game.rooms(room_id,mode,seats,game_state,deadline_ms,status) VALUES($1,'free',$2,'{}',$3,'playing')",
    [id,JSON.stringify(seats),Date.now()+120000]);return id;
 }
 const close=(c,id)=>c.query("UPDATE lg_p5p_game.rooms SET status='closed',deadline_ms=NULL WHERE room_id=$1",[id]);
 const totals=async()=> (await op.query("SELECT count(*)::int AS lifetime,count(*) FILTER(WHERE NOT retired)::int AS active,max(slot) AS last_slot,(SELECT count(*)::int FROM lg_p5p_game.rooms) AS game_rooms FROM lg_p5p_scope.rooms")).rows[0];
 await a.query('BEGIN');
 for(let i=0;i<474;i++)await close(a,await add(a,i%25));
 const live=[];
 for(let i=0;i<25;i++)live.push(await add(a,i));
 await a.query('COMMIT');
 assert.deepEqual(await totals(),{lifetime:499,active:25,last_slot:499,game_rooms:499});
 await assert.rejects(add(b,0),/P5_DB_DUPLICATE/); // all admitted groups are currently playing
 await close(a,live[0]);await close(a,live[1]);
 assert.deepEqual(await totals(),{lifetime:499,active:23,last_slot:499,game_rooms:499});
 await a.query('BEGIN');const tentative=await add(a,0);
 const result=add(b,1).then(id=>({id}),error=>({error}));
 let blocked=false;
 for(let i=0;i<30;i++){
  blocked=(await op.query('SELECT $2::int=ANY(pg_blocking_pids($1::int)) AS holds',[b.processID,a.processID])).rows[0].holds;
  if(blocked)break;await sleep(10);
 }
 await a.query('ROLLBACK');
 assert.equal(blocked,true);
 const won=await result;if(won.error)throw won.error;
 assert.deepEqual(await totals(),{lifetime:500,active:24,last_slot:500,game_rooms:500});
 const final=(await op.query('SELECT room,slot FROM lg_p5p_scope.rooms WHERE slot=500 OR room=$1',[tentative])).rows;
 assert.deepEqual(final,[{room:won.id,slot:500}]);
 await assert.rejects(add(a,0),e=>e.code==='P5114'&&/P5_DB_ROOM_LIMIT/.test(e.message));
 await close(a,won.id);
 await assert.rejects(add(a,0),e=>e.code==='P5114');
 assert.deepEqual(await totals(),{lifetime:500,active:23,last_slot:500,game_rooms:500});
 t.diagnostic('ROOM_LIFETIME '+JSON.stringify({competingWriterBlocked:blocked,lastSlotAfterRollback:500,activeAfterRetirement:23,lifetimeAfterRetirement:500,overflow:'P5114',receiptWrites:0}));
});
