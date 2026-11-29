'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Client}=require('pg');
const {setTimeout:delay}=require('node:timers/promises');
const {performance}=require('node:perf_hooks');

const allowed=(variable,user)=>{
 const u=new URL(process.env[variable]);
 assert.equal(u.hostname,'127.0.0.1');
 assert.equal(u.pathname,'/lucky_multiwriter_qa');
 assert.equal(u.username,user);
 assert.equal(u.protocol,'postgresql:');
 assert.equal(u.search,'');
 return u.toString();
};
const operator=allowed('LUCKY_MULTI_ADMIN','lucky_multiwriter_operator');
const writer=allowed('LUCKY_MULTI_WRITER','p5_lab_writer');
const uuid=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');

test('isolated DB: five atomic rooms, bounded receipts, clock expiry and exact cleanup',{timeout:20000},async t=>{
 const owned=[];
 const connect=async connectionString=>{
  const c=new Client({connectionString,connectionTimeoutMillis:1200,statement_timeout:6500});
  c.on('error',()=>{}); // retirement intentionally terminates exact lab sessions
  owned.push(c);
  await c.connect();return c;
 };
 t.after(()=>Promise.allSettled(owned.map(c=>c.end())));
 const [op,locker,w0,w1]=await Promise.all([connect(operator),connect(operator),connect(writer),connect(writer)]);
 assert.notEqual(w0.processID,w1.processID);
 const run=uuid(1), sent=uuid(2), sentRoom=uuid(80), sentSeat=uuid(90);
 const users=Array.from({length:20},(_,i)=>uuid(101+i));
 const rooms=Array.from({length:5},(_,i)=>uuid(201+i));
 const group=i=>users.slice(4*i,4*i+4);
 const allocate=(c,g,binding=run)=>c.query('SELECT p5_lab.allocate($1,$2) AS room',[binding,g]);
 const roll=(c,room,previous,who,n=3,binding=run)=>c.query('SELECT p5_lab.append_roll($1,$2,$3,$4,$5) AS rev',[binding,room,previous,who,n]);
 const roles=(await op.query(`SELECT rolname,rolsuper,rolinherit,rolcreaterole,rolcreatedb,rolbypassrls,
   (SELECT count(*)::int FROM pg_auth_members m WHERE m.member=r.oid) memberships
  FROM pg_roles r WHERE rolname IN ('p5_lab_writer','p5_lab_owner') ORDER BY rolname`)).rows;
 assert.equal(roles.length,2);
 for(const {rolname,...flags} of roles) assert.deepEqual(flags,{rolsuper:false,rolinherit:false,rolcreaterole:false,rolcreatedb:false,rolbypassrls:false,memberships:0},rolname);
 const definer=(await op.query(`SELECT p.proname,p.prosecdef,r.rolname,p.proconfig
   FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
   WHERE n.nspname='p5_lab' ORDER BY p.proname`)).rows;
 assert.deepEqual(definer.map(r=>[r.proname,r.prosecdef]),[['allocate',true],['append_roll',true],['check_live',false]]);
 assert.ok(definer.every(r=>r.rolname==='p5_lab_owner'&&r.proconfig.includes('search_path=pg_catalog, pg_temp')));
 const publicExec=(await op.query(`SELECT count(*)::int n FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace,
   LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
   WHERE n.nspname='p5_lab' AND a.grantee=0 AND a.privilege_type='EXECUTE'`)).rows[0].n;
 assert.equal(publicExec,0);
 await op.query("INSERT INTO p5_lab.runs(run,cutoff) VALUES ($1,clock_timestamp()+interval '60 seconds'),($2,clock_timestamp()+interval '60 seconds')",[run,sent]);
 await op.query('INSERT INTO p5_lab.roster SELECT $1,u,n FROM unnest($2::uuid[]) WITH ORDINALITY AS x(u,n)',[run,users]);
 await op.query('INSERT INTO p5_lab.slots SELECT $1,n,r FROM unnest($2::uuid[]) WITH ORDINALITY AS x(r,n)',[run,rooms]);
 await op.query("INSERT INTO p5_lab.bindings VALUES ('p5_lab_writer',$1)",[run]);
 await op.query('INSERT INTO p5_lab.slots VALUES ($1,1,$2)',[sent,sentRoom]);
 await op.query('INSERT INTO p5_lab.rooms VALUES ($1,1,$2,1)',[sent,sentRoom]);
 await op.query('INSERT INTO p5_lab.roster VALUES ($1,$2,1)',[sent,sentSeat]);
 await op.query('INSERT INTO p5_lab.seats VALUES ($1,$2,$3,0)',[sent,sentRoom,sentSeat]);
 await op.query('INSERT INTO p5_lab.receipts VALUES ($1,$2,1,$3,6)',[sent,sentRoom,sentSeat]);
 const state=async id=>(await op.query(`SELECT
   (SELECT count(*)::int FROM p5_lab.runs WHERE run=$1) runs,
   (SELECT count(*)::int FROM p5_lab.slots WHERE run=$1) slots,
   (SELECT count(*)::int FROM p5_lab.roster WHERE run=$1) roster,
   (SELECT count(*)::int FROM p5_lab.rooms WHERE run=$1) rooms,
   (SELECT count(*)::int FROM p5_lab.seats WHERE run=$1) seats,
   (SELECT count(*)::int FROM p5_lab.receipts WHERE run=$1) receipts,
   (SELECT count(*)::int FROM p5_lab.bindings WHERE run=$1) bindings`,[id])).rows[0];
 const outsideFingerprint=async()=>{
  const d=await op.query('SELECT * FROM p5_lab.receipts WHERE run=$1',[sent]);return d.rows;
 };
 const sentinel=await outsideFingerprint();
 await assert.rejects(w0.query('SELECT * FROM p5_lab.slots'),{code:'42501'});
 await assert.rejects(w1.query('UPDATE p5_lab.runs SET retired=true'),{code:'42501'});
 await assert.rejects(w0.query('SELECT p5_lab.check_live($1)',[run]),{code:'42501'});
 await assert.rejects(w1.query('SET ROLE p5_lab_owner'),{code:'42501'});
 await assert.rejects(allocate(w0,group(0),sent),{code:'P5101'});
 for(const bad of [group(0).slice(0,3),[...group(0).slice(0,3),sentSeat],
  [users[0],users[0],users[1],users[2]],null])
  await assert.rejects(allocate(w1,bad),{code:'P5102'});
 assert.equal((await state(run)).rooms,0);
 // Two writers may request the same roster simultaneously; one and only one wins.
 const at=performance.now();
 const dup=await Promise.allSettled([allocate(w0,group(0)),allocate(w1,group(0))]);
 const admitted=[dup.find(x=>x.status==='fulfilled').value.rows[0].room];
 assert.equal(dup.filter(x=>x.status==='fulfilled').length,1);
 assert.equal(dup.find(x=>x.status==='rejected').reason.code,'P5103');
 const rest=(await Promise.all([w0,w1].map(async(c,i)=>{
  const out=[];
  for(let j=i+1;j<5;j+=2)out.push([j,await allocate(c,group(j))]);
  return out;
 }))).flat().sort(([a],[b])=>a-b).map(([,r])=>r);
 admitted.push(...rest.map(x=>x.rows[0].room));
 const allocateMs=performance.now()-at;
 assert.deepEqual([...admitted].sort(),rooms);
 for(let i=0;i<5;i++){
  const proof=await op.query('SELECT uid FROM p5_lab.seats WHERE run=$1 AND room=$2 ORDER BY seat',[run,admitted[i]]);
  assert.deepEqual(proof.rows.map(x=>x.uid),group(i));
 }
 assert.deepEqual(await state(run),{runs:1,slots:5,roster:20,rooms:5,seats:20,receipts:0,bindings:1});
 // Complete the DB fixture's capacity hold independently of roster uniqueness:
 // the owner releases the only matching four seats in this transaction, but no room slot.
 await locker.query('BEGIN');
 try{
  await locker.query('DELETE FROM p5_lab.seats WHERE run=$1 AND room=$2',[run,admitted[0]]);
  await locker.query('SET LOCAL SESSION AUTHORIZATION p5_lab_writer');
  await assert.rejects(allocate(locker,group(0)),{code:'P5104'});
 }finally{await locker.query('ROLLBACK');}
 await assert.rejects(roll(w0,sentRoom,0,sentSeat),{code:'P5105'});
 await assert.rejects(roll(w1,admitted[0],0,users[1]),{code:'P5106'});
 await assert.rejects(roll(w1,admitted[0],0,users[0],7),{code:'P5106'});
 const conflict=await Promise.allSettled([roll(w0,admitted[0],0,users[0]),roll(w1,admitted[0],0,users[0])]);
 assert.equal(conflict.filter(x=>x.status==='fulfilled').length,1);
 assert.equal(conflict.find(x=>x.status==='rejected').reason.code,'P5106');
 const rollAt=performance.now();
 for(let round=0;round<4;round++){
  await Promise.all([w0,w1].map(async(c,lane)=>{
   for(let i=lane;i<5;i+=2){
    if(i===0&&round===0)continue;
    const result=await roll(c,admitted[i],round,group(i)[round]);
    assert.equal(result.rows[0].rev,round+1);
   }
  }));
 }
 const shortRollMs=performance.now()-rollAt;
 assert.equal((await state(run)).receipts,20);
 await assert.rejects(roll(w0,admitted[0],4,users[0]),{code:'P5106'});
 // Queue a valid allocation before cutoff; release its run lock after cutoff.
 // The function must re-check the DB clock after waiting, not trust its start time.
 const cutoff=(await op.query(`UPDATE p5_lab.runs SET cutoff=clock_timestamp()+interval '1000 milliseconds' WHERE run=$1 RETURNING cutoff`,[run])).rows[0].cutoff;
 await locker.query('BEGIN');
 let blockedAtCutoff=0;
 try{
  await locker.query('SELECT 1 FROM p5_lab.runs WHERE run=$1 FOR UPDATE',[run]);
  await locker.query('SELECT 1 FROM p5_lab.rooms WHERE run=$1 AND room=$2 FOR UPDATE',[run,admitted[0]]);
  const blocked=Promise.all([
   allocate(w0,group(0)).then(()=>null,e=>e.code),
   roll(w1,admitted[0],4,users[0]).then(()=>null,e=>e.code)
  ]);
  for(let j=0;j<35;j++){
   blockedAtCutoff=(await op.query("SELECT count(*)::int n FROM pg_stat_activity WHERE pid=ANY($1::int[]) AND wait_event_type='Lock'",[[w0.processID,w1.processID]])).rows[0].n;
   if(blockedAtCutoff===2)break;
   await delay(20);
  }
  assert.equal(blockedAtCutoff,2);
  await delay(Math.max(0,cutoff.getTime()-Date.now()+75));
  await locker.query('COMMIT');
  assert.deepEqual(await blocked,['P5101','P5101']);
 }finally{await locker.query('ROLLBACK');}
 await assert.rejects(allocate(w1,group(1)),{code:'P5101'});
 await assert.rejects(roll(w1,admitted[0],4,users[0]),{code:'P5101'});
 assert.equal((await state(run)).receipts,20);
 assert.deepEqual(await outsideFingerprint(),sentinel);

 // A privileged operator, not the writer, retires exactly one test role.
 await w0.query('BEGIN'); // include an idle-in-transaction session in retirement
 await w0.query('SELECT 1');
 await op.query('ALTER ROLE p5_lab_writer NOLOGIN');
 assert.equal((await op.query("SELECT rolcanlogin FROM pg_roles WHERE rolname='p5_lab_writer'")).rows[0].rolcanlogin,false);
 await op.query('UPDATE p5_lab.runs SET retired=true WHERE run=$1',[run]);
 const retired=await op.query(`SELECT pg_terminate_backend(pid,3000) terminated
 FROM pg_stat_activity WHERE datname=current_database() AND usename='p5_lab_writer'`);
 assert.deepEqual(retired.rows,[{terminated:true},{terminated:true}]);
 const sessions=await op.query(`SELECT count(*)::int n FROM pg_stat_activity
  WHERE datname=current_database() AND usename='p5_lab_writer'`);
 assert.equal(sessions.rows[0].n,0);
 await assert.rejects(connect(writer),{code:'28000'});
 assert.equal((await op.query('DELETE FROM p5_lab.runs WHERE run=$1',[run])).rowCount,1);
 assert.deepEqual(await state(run),{runs:0,slots:0,roster:0,rooms:0,seats:0,receipts:0,bindings:0});
 assert.deepEqual(await state(sent),{runs:1,slots:1,roster:1,rooms:1,seats:1,receipts:1,bindings:0});
 assert.deepEqual(await outsideFingerprint(),sentinel);
 t.diagnostic('P5_WRITER_RESULT '+JSON.stringify({writerSessions:2,rooms:5,seats:20,receipts:20,
  allocateMs:+allocateMs.toFixed(2),remainingRollBatchMs:+shortRollMs.toFixed(2),
  blockedAtCutoff,postCutoffWrites:0,retiredSessions:2,remainingWriterSessions:0,scopedRowsAfterCleanup:0,sentinelIntact:true}));
});

test('operator termination rolls back a real uncommitted roll after deadline',{timeout:10000},async t=>{
 // First scenario retired this role. Use a fresh local binding and restart
 // that fixture login; never recreate a hosted credential from this script.
 const op=new Client({connectionString:operator,connectionTimeoutMillis:1200,statement_timeout:3000});
 const w=new Client({connectionString:writer,connectionTimeoutMillis:1200,statement_timeout:3000});
 w.on('error',()=>{});
 t.after(()=>Promise.allSettled([w.end(),op.end()]));
 await op.connect();
 const id=uuid(3),room=uuid(300),users=Array.from({length:4},(_,i)=>uuid(310+i));
 await op.query('ALTER ROLE p5_lab_writer LOGIN');
 await w.connect();
 await op.query("INSERT INTO p5_lab.runs(run,cutoff) VALUES ($1,clock_timestamp()+interval '900 milliseconds')",[id]);
 await op.query('INSERT INTO p5_lab.slots VALUES ($1,1,$2)',[id,room]);
 await op.query('INSERT INTO p5_lab.roster SELECT $1,u,n FROM unnest($2::uuid[]) WITH ORDINALITY AS x(u,n)',[id,users]);
 await op.query("INSERT INTO p5_lab.bindings VALUES ('p5_lab_writer',$1)",[id]);
 assert.equal((await w.query('SELECT p5_lab.allocate($1,$2) room',[id,users])).rows[0].room,room);
 await w.query('BEGIN');
 assert.equal((await w.query('SELECT p5_lab.append_roll($1,$2,0,$3,6) rev',[id,room,users[0]])).rows[0].rev,1);
 const ownWrites=(await op.query(`SELECT state,backend_xid IS NOT NULL AS xid
  FROM pg_stat_activity WHERE pid=$1 AND datname=current_database() AND usename='p5_lab_writer'`,[w.processID])).rows[0];
 assert.deepEqual(ownWrites,{state:'idle in transaction',xid:true});
 const persisted=async()=> (await op.query(`SELECT revision,
   (SELECT count(*)::int FROM p5_lab.receipts WHERE run=$1) n FROM p5_lab.rooms WHERE run=$1`,[id])).rows[0];
 assert.deepEqual(await persisted(),{revision:0,n:0});
 // Poll the DB clock rather than use a client clock to declare cutoff.
 let expired=false;
 for(let j=0;j<100&&!expired;j++){
  expired=(await op.query('SELECT clock_timestamp()>=cutoff expired FROM p5_lab.runs WHERE run=$1',[id])).rows[0].expired;
  if(!expired)await delay(20);
 }
 assert.equal(expired,true);
 await op.query('ALTER ROLE p5_lab_writer NOLOGIN');
 const killed=await op.query(`SELECT pg_terminate_backend(pid,3000) ended FROM pg_stat_activity
   WHERE datname=current_database() AND usename='p5_lab_writer' AND pid=$1`,[w.processID]);
 assert.deepEqual(killed.rows,[{ended:true}]);
 assert.deepEqual(await persisted(),{revision:0,n:0});
 const sessions=(await op.query("SELECT count(*)::int n FROM pg_stat_activity WHERE datname=current_database() AND usename='p5_lab_writer'")).rows[0].n;
 assert.equal(sessions,0);
 assert.equal((await op.query('DELETE FROM p5_lab.runs WHERE run=$1',[id])).rowCount,1);
 assert.equal((await op.query('SELECT count(*)::int n FROM p5_lab.runs')).rows[0].n,1); // earlier sentinel
 t.diagnostic('P5_ABORT_RESULT '+JSON.stringify({preCutoffUncommittedRolls:1,
  committedAfterTermination:0,roomRevisionAfterTermination:0,remainingWriterSessions:sessions,sentinelRunCount:1}));
});
