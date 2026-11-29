'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Client,Pool}=require('pg'),{randomUUID,randomBytes}=require('node:crypto');
const {setTimeout:sleep}=require('node:timers/promises'),{performance}=require('node:perf_hooks'),path=require('node:path');
const fixture=process.env.LUCKY_REHEARSAL_FIXTURE??path.join(__dirname,'..');
const root=path.resolve(process.env.LUCKY_REHEARSAL_RUNTIME);
const {render}=require(path.join(fixture,'catalog/render-catalog.cjs'));
const {ROOM_HEALTH_SQL}=require(path.join(root,'soak-readback.cjs'));
const budgetSQL=ROOM_HEALTH_SQL.replace('SELECT count(*)::int receipts FROM lg_p5p_game.turn_receipts','SELECT used AS receipts FROM lg_p5p_scope.receipt_budget WHERE singleton');
assert.notEqual(budgetSQL,ROOM_HEALTH_SQL);
const rules=require(path.join(root,'backend/railway/multi-board-rules.cjs'));
const {run,role}=require(path.join(root,'compiled-run.json'));
const url = new URL(process.env.LUCKY_CATALOG_OPERATOR_URL);
assert.equal(url.hostname,'127.0.0.1');assert.equal(url.pathname,'/lucky_catalog_qa');assert.equal(url.username,'lucky_catalog_operator');
const q=(xs,p)=>Number(xs.toSorted((a,b)=>a-b)[Math.ceil(xs.length*p)-1].toFixed(3));
const describe=xs=>({p50:q(xs,.5),p95:q(xs,.95),max:q(xs,1)});
test('benchmark exact generated heartbeat SQL with scoped RLS on PostgreSQL 17', {timeout:90000}, async t=>{
 const op=new Client({connectionString:url.href});await op.connect();t.after(()=>op.end());
 const roster=Array.from({length:100},()=>randomUUID()),cfg={run,ref:'tpwmcozkzlvolehozzri',db:'lucky_catalog_qa',uids:roster};
 await op.query(render(cfg,'prepare').sql);
 // Comparison only: do not grant this privilege in a hosted catalog.
 await op.query(`GRANT SELECT ON lg_p5p_scope.receipt_budget TO ${role}`);
 const pass=randomBytes(20).toString('hex'),exp=(await op.query('SELECT expiry FROM lg_p5p_scope.marker')).rows[0].expiry.toISOString();
 await op.query(`ALTER ROLE ${role} LOGIN PASSWORD '${pass}' VALID UNTIL '${exp}'`);
 const dsn=new URL(url.href);dsn.username=role;dsn.password=pass;
 const pool=new Pool({connectionString:dsn.href,max:1,connectionTimeoutMillis:1000,statement_timeout:1300,query_timeout:1800});t.after(()=>pool.end());
 const writer=new Client({connectionString:dsn.href});await writer.connect();t.after(()=>writer.end());
 const names=['one','two','three','four'],game=rules.create(names),ids=[],st=new Map();
 for(let band=0;band<9;band++){
  const rooms=roster.filter((_,i)=>i%4===0).map((_,i)=>({id:randomUUID(),seats:roster.slice(i*4,i*4+4).map(uid=>({uid}))}));
  for(const r of rooms){await writer.query("INSERT INTO lg_p5p_game.rooms(room_id,mode,seats,game_state,deadline_ms,status) VALUES ($1,'free',$2,$3,$4,'playing')",[r.id,JSON.stringify(r.seats),game,Date.now()+85000]);ids.push(r.id);st.set(r.id,0);}
  if(band<8)await writer.query("UPDATE lg_p5p_game.rooms SET status='finished',deadline_ms=NULL WHERE status='playing'");
 }
 let total=0;
 const append=async(id,n)=>{
  const start=st.get(id);
  await writer.query('BEGIN');
  try{
   await writer.query(`INSERT INTO lg_p5p_game.turn_receipts(room_id,revision,previous_revision,lease_epoch,event_type,actor_index,roll,outcome,game_state,award_events)
    SELECT $1,i,i-1,1,'roll',0,3,'{"type":"normal","reward":0}'::jsonb,$4::jsonb,'[]'::jsonb FROM generate_series($2::int,$3::int) AS i`,[id,start+1,start+n,game]);
   await writer.query('UPDATE lg_p5p_game.rooms SET revision=$2 WHERE room_id=$1',[id,start+n]);
   await writer.query('COMMIT');st.set(id,start+n);total+=n;
  }catch(e){await writer.query('ROLLBACK').catch(()=>{});throw e;}
 };
 let k=0;
 const fill=async n=>{while(total<n){await append(ids[k++%ids.length],Math.min(n-total,90));}};
 for(const target of [0,2000,17900]){
  await fill(target);
  await op.query('ANALYZE lg_p5p_game.rooms; ANALYZE lg_p5p_game.turn_receipts');
  const coldStart=performance.now(),cold=await pool.connect(),coldMs=performance.now()-coldStart;cold.release(true);
  const checkout=[],elapsed=[],counter=[],writes=[];
  let writeError,done=false;
  const concurrent=(async()=>{while(!done){const a=performance.now();await append(ids[200+k++%25],1);writes.push(performance.now()-a);await sleep(Math.max(0,200-(performance.now()-a)));}})().catch(e=>{writeError=e;});
  try{
   for(let i=0;i<32;i++){
    const a=performance.now(),client=await pool.connect(),b=performance.now();
    checkout.push(b-a);
    try{const {rows:[x]}=await client.query(ROOM_HEALTH_SQL,[run]);elapsed.push(performance.now()-b);
     assert.equal(x.revisionSum,x.receipts);assert.equal(x.roomsCreated,225);assert.equal(x.rooms,25);
     const c=performance.now(),{rows:[compare]}=await client.query(budgetSQL,[run]);
     counter.push(performance.now()-c);assert.equal(compare.revisionSum,compare.receipts);
    }finally{client.release();}
    await sleep(35);
   }
  }finally{done=true;await concurrent;}
  if(writeError)throw writeError;
  const explain=[],altExplain=[];let plan=null,altPlan=null;
  for(let i=0;i<5;i++){
   const x=(await pool.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+ROOM_HEALTH_SQL,[run])).rows[0]['QUERY PLAN'][0];
   explain.push(x['Execution Time']);plan=x.Plan;
   const y=(await pool.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+budgetSQL,[run])).rows[0]['QUERY PLAN'][0];
   altExplain.push(y['Execution Time']);altPlan=y.Plan;
  }
  const last=await pool.connect();last.release(true);
  t.diagnostic('HEARTBEAT_SQL '+JSON.stringify({target,receipts:total,newLocalSessionMs:+coldMs.toFixed(3),checkoutMs:describe(checkout),responseMs:describe(elapsed),explainExecMs:describe(explain),plans:{hit:plan['Shared Hit Blocks'],read:plan['Shared Read Blocks']},counterResponseMs:describe(counter),counterExplainExecMs:describe(altExplain),counterPlan:{hit:altPlan['Shared Hit Blocks'],read:altPlan['Shared Read Blocks']},concurrentCommits:writes.length,writesMs:describe(writes)}));
 }
});
