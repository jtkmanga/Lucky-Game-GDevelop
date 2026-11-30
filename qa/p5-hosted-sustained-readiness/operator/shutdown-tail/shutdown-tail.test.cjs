'use strict';
const assert=require('node:assert/strict'),{test}=require('node:test'),{Client}=require('pg');
const {randomUUID,randomBytes}=require('node:crypto'),{setTimeout:sleep}=require('node:timers/promises');
const {render}=require('../catalog/render-catalog.cjs');
const url=new URL(process.env.LUCKY_CATALOG_OPERATOR_URL);
assert.equal(url.hostname,'127.0.0.1');assert.equal(url.pathname,'/lucky_catalog_qa');
assert.equal(url.username,'lucky_catalog_operator');
test('independent receipt gate during shutdown tail on native PG17', {timeout:20000},async t=>{
 const op=new Client({connectionString:url.href});await op.connect();t.after(()=>op.end());
 const run=randomUUID(),roster=Array.from({length:100},()=>randomUUID()),id=randomUUID();
 const {sql,role}=render({run,ref:'tpwmcozkzlvolehozzri',db:'lucky_catalog_qa',uids:roster},'prepare');
 await op.query(sql);
 const pass=randomBytes(20).toString('hex');await op.query("ALTER ROLE "+role+" LOGIN PASSWORD '"+pass+"'");
 const dsn=new URL(url.href);dsn.username=role;dsn.password=pass;
 const make=async()=>{const c=new Client({connectionString:dsn.href});c.on('error',()=>{});await c.connect();t.after(()=>c.end().catch(()=>{}));return c;};
 const a=await make(),b=await make(),slow=await make();
 assert.equal((await a.query('SHOW transaction_timeout')).rows[0].transaction_timeout,'1200ms');
 const seats=roster.slice(0,4).map(uid=>({uid}));
 await a.query("INSERT INTO lg_p5p_game.rooms(room_id,mode,seats,game_state,deadline_ms,status) VALUES($1,'free',$2,'{}',$3,'playing')",
   [id,JSON.stringify(seats),Date.now()+120000]);
 const write=async(c,rev)=>{
  await c.query("INSERT INTO lg_p5p_game.turn_receipts(room_id,revision,previous_revision,lease_epoch,event_type,actor_index,outcome,game_state,award_events) VALUES($1,$2,$2::bigint-1,1,'timeout',0,'{}','{}','[]')",[id,rev]);
  await c.query("UPDATE lg_p5p_game.rooms SET revision=$2 WHERE room_id=$1",[id,rev]);
 };
 const counts=async()=> (await op.query("SELECT (SELECT count(*)::int FROM lg_p5p_game.turn_receipts) AS receipts,(SELECT used FROM lg_p5p_scope.receipt_budget) AS used,(SELECT revision::int FROM lg_p5p_game.rooms WHERE room_id=$1) AS revision",[id])).rows[0];
 // Local accelerated operator clocks; do not change the catalog renderer.
 const boundary=(await op.query("UPDATE lg_p5p_scope.marker SET intake_stop=statement_timestamp()+interval '600 milliseconds',expiry=statement_timestamp()+interval '2200 milliseconds' RETURNING intake_stop")).rows[0].intake_stop;
 await a.query('BEGIN');
 await write(a,1); // still settling after synthetic runner dispatch ended
 const prior=(await a.query('SELECT transaction_timestamp()<$1 AS old_tx',[boundary])).rows[0].old_tx;
 assert.equal(prior,true);
 await slow.query('BEGIN');
 await sleep(750);
 assert.equal((await a.query('SELECT clock_timestamp()>$1 AS past_intake',[boundary])).rows[0].past_intake,true);
 await b.query('BEGIN');
 await assert.rejects(write(b,2),e=>e.code==='42501');await b.query('ROLLBACK');
 await write(a,2); // pre-intake transaction can add one more before expiry
 await a.query('COMMIT');
 assert.deepEqual(await counts(),{receipts:2,used:2,revision:2});
 await sleep(550);
 await assert.rejects(slow.query('SELECT 1'));
 assert.deepEqual(await counts(),{receipts:2,used:2,revision:2});
 await sleep(1000);
 assert.equal((await b.query('SELECT lg_p5p_scope.live() AS live')).rows[0].live,false);
 assert.deepEqual(await counts(),{receipts:2,used:2,revision:2});
 t.diagnostic('TAIL_RECEIPTS '+JSON.stringify({postTarget:2,startedAtOrAfterIntakeRejected:true,pastIntakeOldTransactionAllowed:true,blockedAtTransactionTimeout:true,visibilityExpired:true,...await counts()}));
});
