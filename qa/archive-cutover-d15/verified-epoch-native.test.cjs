'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const path=require('node:path'), os=require('node:os'), fs=require('node:fs');
const {spawnSync}=require('node:child_process'), {createHash,randomBytes}=require('node:crypto'),net=require('node:net');
const root=path.resolve(__dirname,'../..');
const {createRoomLeaseStore,createArchiveWriterCandidate}=require('../../backend/supabase/room-lease-store.cjs');
const {archivePreviousCandidate}=require('../../backend/railway/verified-archive-closer.cjs');
const {readProvisionalArchive,verifyArchiveReaderRole}=require('../../backend/railway/provisional-archive-reader.cjs');
const {getPeriod,previousPeriod}=require('../../backend/storage/score-periods.cjs');
const packagedFence=process.env.LUCKY_QA_ARCHIVE_PACKAGED==='1'?
 require('../../railway-runtime/backend/supabase/archive-writer-startup.cjs'):null;
const schema={
 '001_game_private_schema.sql':'b7439dfb87b1ed4d90d0d9d2a63a5749ee5070f6',
 '002_room_lease_draft.sql':'1e0f66daf316c839ba7c92acf83bd8602802fedf',
 '003_turn_receipts_draft.sql':'bf63b6ec4c7ed916833d8a886c59bf8d199ea0af',
 '004_railway_runtime_access_PROPOSAL.sql':'1a50dd0da9b2ac2e8a2399d5cbac77dab2c141b7',
 '005_restricted_login_no_password.sql':'baa14f19ae0b2d912b6ccd96d432fdcc5787c9a7'
};
const uid=i=>'aaaaaaaa-0000-4000-8000-'+String(i).padStart(12,'0');
const player=uid(1), owner=uid(99), db='lucky_qa_award_period';
const ns={free:1279739393,vip:1279739394};
const paths={
 'qa/archive-cutover-d15/managed-writer-only.PROPOSAL.sql':'560a1025a79ae04dc7e260189c0a1d96c7646f4a',
 'qa/archive-cutover-d15/require-score-period.PROPOSAL.sql':'c90834d81dc3357820b70706f37f1622722b12e8',
 'qa/award-period-open/proposal.sql':'fc1f2bbf4882b35f777bf04e43a86b8f93a3ca23',
 'qa/archive-append/proposal.sql':'dae2225c455491c1085f5bf7d35f062b8d833ace',
 'backend/railway/verified-archive-closer.cjs':'04d9f69479d466ef5408d52ec69986df1c49c145',
 'qa/archive-append/role-rehearsal.PROPOSAL.sql':'01611f5f6ee015575bf4f64c55c6e8ec085a691c',
 'backend/railway/provisional-archive-reader.cjs':'7529523869848e768a9cb60a7ab91b765556999b',
 'qa/archive-append/bounded-catchup.PROPOSAL.sql':'6c4a8b894d645ede7731d74316d733a3bd5fe885',
 'qa/archive-append/verified-epoch.PROPOSAL.sql':'79732a8a6dbef712864f3413996787bd14fdcea6',
 'backend/railway/v12-leaderboard-rows.cjs':'5154aaa260f9a77e9ebf769023c7346ecbf04888',
 'backend/supabase/room-lease-store.cjs':'27bfd10009c8a66893c189e83fed09bfef1ee727',
 'backend/supabase/award-period-fence.cjs':'38881694d5aff11d086172f4fabeca736d374ba9',
 'backend/storage/score-periods.cjs':'3c305490864150a2184ab3d46a3b41fea7792796',
 ...Object.fromEntries(Object.entries(schema).map(([p,sha])=>['backend/supabase/'+p,sha]))
};
function pinned(p) {
 const b=fs.readFileSync(path.join(root,p));
 assert.equal(createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex'),paths[p],p);
 return b.toString();
}
const input=process.env.LUCKY_PG17_BIN, mod=process.env.LUCKY_PG_DRIVER;
test('PG17 archive fence and late award cutover',{timeout:35000},async t=>{
 assert.ok(path.isAbsolute(input||'')&&path.isAbsolute(mod||''),'explicit disposable PG17 bin and pinned pg dependency required');
 for(const p of Object.keys(paths))pinned(p);
 const {Pool}=require(mod);
 assert.equal(require(path.join(mod,'package.json')).version,'8.23.1');
 const env={PATH:'/usr/bin:/bin',LC_ALL:'C',...(process.env.LD_LIBRARY_PATH?{LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH}:{})};
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'lga-')), data=path.join(tmp,'data');
 const probe=net.createServer();
 await new Promise((resolve,reject)=>probe.once('error',reject).listen(0,'127.0.0.1',resolve));
 const port=probe.address().port;
 await new Promise((resolve,reject)=>probe.close(e=>e?reject(e):resolve()));
 const password=randomBytes(32).toString('hex');
 const pools=[];
 let started=false;
 function run(cmd,args,body) {
  const r=spawnSync(path.join(input,cmd),args,{input:body,encoding:'utf8',env,timeout:11000});
  assert.ifError(r.error); assert.equal(r.status,0,r.stderr+r.stdout);
  assert.doesNotMatch(r.stderr,/\b(?:ERROR|FATAL|PANIC):/); return r.stdout;
 }
 t.after(async()=>{
  await Promise.allSettled(pools.map(p=>p.end()));
  if(started)run('pg_ctl',['-D',data,'-m','fast','-w','stop']);
  fs.rmSync(tmp,{recursive:true,force:true});
 });
 assert.match(run('postgres',['--version']),/^postgres \(PostgreSQL\) 17\./);
 run('initdb',['-D',data,'-A','reject','-U','fixture_bootstrap','--no-locale','-E','UTF8']);
 function offline(sql,which=db){
  run('postgres',['--single','-D',data,'-j',which],sql.replace(/\n[ \t]*\n/g,'\n').trim()+'\n\n');
 }
 offline('CREATE DATABASE '+db,'postgres');
 offline(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
 CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
 DO $$ DECLARE n int; BEGIN FOR n IN 1..10000 LOOP
 CREATE TABLE public.oid_probe(i int);
 IF 'public.oid_probe'::regclass::oid>=16384 THEN DROP TABLE public.oid_probe; RETURN; END IF;
 DROP TABLE public.oid_probe;
 END LOOP; RAISE EXCEPTION 'OID not allocated'; END $$;`);
 for(const p of Object.keys(schema))offline(pinned('backend/supabase/'+p));
 const now=Date.now();
 const clocks=Object.fromEntries(['free','vip'].map(mode=>
  [mode,new Date(getPeriod(mode,now).endMs+250).toISOString()]));
 const closerClock="COALESCE(NULLIF(current_setting('lucky.qa.archive_clock',true),'')::timestamptz,statement_timestamp())";
 const append=pinned('qa/archive-append/proposal.sql');
 assert.equal(append.split('statement_timestamp()').length,2);
 
 offline(`CREATE TABLE game.staging_acceptance_binding(project_ref text,room_id uuid);
 INSERT INTO game.rooms(room_id,mode,seats,game_state,status)
 VALUES ('${uid(50)}','free','[]','{}','closed');
 INSERT INTO game.staging_acceptance_binding VALUES('tpwmcozkzlvolehozzri','${uid(50)}');
 INSERT INTO auth.users VALUES ('${player}');
 INSERT INTO game.players(uid,display_name,name_key) VALUES ('${player}','fixture','fixture');`);
 if(packagedFence){
  offline(`CREATE ROLE fixture_migrator LOGIN CREATEROLE NOINHERIT NOBYPASSRLS NOSUPERUSER;
  ALTER SCHEMA game OWNER TO fixture_migrator;
  ALTER TABLE game.score_events OWNER TO fixture_migrator;
  ALTER TABLE game.leaderboard_archives OWNER TO fixture_migrator;
  ALTER TABLE game.staging_acceptance_binding OWNER TO fixture_migrator;
  ALTER TABLE game.rooms OWNER TO fixture_migrator;`);
  const preview=pinned('qa/archive-cutover-d15/managed-writer-only.PROPOSAL.sql');
  offline("SET SESSION AUTHORIZATION fixture_migrator;\nBEGIN;\n"+preview+"\nCOMMIT;\nRESET SESSION AUTHORIZATION;");
 }else{
  offline("SET lucky.disposable_award_period_qa='on';\n"+pinned('qa/award-period-open/proposal.sql'));
  offline(pinned('qa/archive-cutover-d15/require-score-period.PROPOSAL.sql'));
 }
 // Lab-only simulated closer and reader are never included in managed preview.
 offline("SET lucky.disposable_append_qa='on';\n"+append.replace('statement_timestamp()',closerClock));
 offline("SET lucky.disposable_append_qa='on';\n"+pinned('qa/archive-append/verified-epoch.PROPOSAL.sql'));
 offline("SET lucky.disposable_append_qa='on';\n"+pinned('qa/archive-append/bounded-catchup.PROPOSAL.sql').replace('statement_timestamp()',closerClock));
 offline("SET lucky.disposable_append_qa='on';\n"+pinned('qa/archive-append/role-rehearsal.PROPOSAL.sql').replace('statement_timestamp()',closerClock));
 offline(`CREATE ROLE fixture_closer LOGIN; GRANT lucky_qa_archive_writer TO fixture_closer;
 CREATE ROLE fixture_reader LOGIN; GRANT lucky_qa_archive_reader TO fixture_reader;`);
 offline(['free','vip'].map((mode,i)=>`
 INSERT INTO game.rooms(room_id,mode,seats,game_state,deadline_ms,status,lease_owner,lease_epoch,lease_until)
 VALUES ('${uid(10+i)}','${mode}','[{"uid":"${player}","name":"fixture"}]'::jsonb,
 '{"over":false}'::jsonb,1,'playing','${owner}',1,clock_timestamp()+interval '30 minutes');
 `).join('\n'));
 const users=['fixture_bootstrap','lucky_game_server_login','fixture_closer','fixture_reader'];
 offline("SET password_encryption='scram-sha-256';\n"+users.map(u=>"ALTER ROLE "+u+" PASSWORD '"+password+"';").join('\n'));
 fs.writeFileSync(path.join(data,'pg_hba.conf'),`host ${db} ${users.join(',')} 127.0.0.1/32 scram-sha-256
`);
 const logfile=path.join(tmp,'postgres.log');
 try{run('pg_ctl',['-D',data,'-l',logfile,'-o',`-h 127.0.0.1 -c unix_socket_directories= -p ${port}`,'-w','start']);}
 catch(e){throw Error(e.message+'\n'+(fs.existsSync(logfile)?fs.readFileSync(logfile,'utf8'):''));}
 started=true;
 const getPool=user=>{const p=new Pool({host:'127.0.0.1',port,database:db,user,password,ssl:false,max:2,
   statement_timeout:2000,connectionTimeoutMillis:2000}); pools.push(p);return p;};
 const boot=getPool('fixture_bootstrap'),raw=getPool('lucky_game_server_login'),
   closer=getPool('fixture_closer'),reader=getPool('fixture_reader');
 assert.equal((await boot.query('SELECT host(inet_server_addr()) addr')).rows[0].addr,'127.0.0.1');
 await t.test('reader startup accepts dedicated role only and refuses authority drift',async()=>{
  await verifyArchiveReaderRole(reader,'fixture_reader');
  await assert.rejects(verifyArchiveReaderRole(closer,'fixture_closer'),/READER_CONTRACT/);
  await boot.query('GRANT SELECT(display_name) ON game.players TO lucky_qa_archive_reader');
  try{await assert.rejects(verifyArchiveReaderRole(reader,'fixture_reader'),/READER_CONTRACT/);}
  finally{await boot.query('REVOKE SELECT(display_name) ON game.players FROM lucky_qa_archive_reader');}
  await boot.query('CREATE POLICY fixture_partial_archive_visibility ON game.leaderboard_archives AS RESTRICTIVE FOR SELECT USING(false)');
  try{await assert.rejects(verifyArchiveReaderRole(reader,'fixture_reader'),/READER_CONTRACT/);}
  finally{await boot.query('DROP POLICY fixture_partial_archive_visibility ON game.leaderboard_archives');}
  await verifyArchiveReaderRole(reader,'fixture_reader');
 });

 if(packagedFence)await t.test('packaged writer startup fails closed and proves both session modes',async()=>{
  const assertStartup=packagedFence.createArchiveFencedLeaseStore(raw,null).assertStartup;
  await boot.query('ALTER TABLE game.score_events DISABLE TRIGGER require_score_period');
  try{await assert.rejects(assertStartup(),/database contract could not be verified/);}
  finally{await boot.query('ALTER TABLE game.score_events ENABLE ALWAYS TRIGGER require_score_period');}
  await boot.query('GRANT SELECT(snapshot) ON game.leaderboard_archives TO lucky_game_runtime');
  try{await assert.rejects(assertStartup(),/database contract could not be verified/);}
  finally{await boot.query('REVOKE SELECT(snapshot) ON game.leaderboard_archives FROM lucky_game_runtime');}
  await assertStartup();
  for(const mode of ['free','vip']){
   const key=Math.floor((getPeriod(mode,Date.now()).startMs+7*3600000)/86400000);
   const check=await boot.connect();
   try{
    assert.equal((await check.query('SELECT pg_try_advisory_lock($1,$2) AS free',[ns[mode],key])).rows[0].free,true);
    await check.query('SELECT pg_advisory_unlock($1,$2)',[ns[mode],key]);
   }finally{check.release(true);}
  }
 });

 async function snapshot(r){
  return (await boot.query(`SELECT r.revision::int,
   (SELECT count(*)::int FROM game.turn_receipts WHERE room_id=r.room_id) AS receipts,
   (SELECT count(*)::int FROM game.score_events WHERE game_id=r.room_id) AS awards
   FROM game.rooms r WHERE room_id=$1`,[r])).rows[0];
 }
 for(const [i,mode] of ['free','vip'].entries())await t.test(mode+': fail closed, fence late award, one immutable archive',async()=>{
  const roomId=uid(10+i);
  const params={roomId,ownerId:owner,leaseEpoch:1,expectedRevision:0,game:{over:false},
   deadlineMs:Date.now()+20000,awards:[{eventId:'fixture-'+mode,uid:player,mode,
   gameId:roomId,kind:'lucky_box',points:10}],receipt:{type:'roll',actorIndex:0,dice:2,outcome:{reward:10}}};
  await assert.rejects(createRoomLeaseStore(raw).commitFencedTurn(params),{code:'23514'});
  assert.equal((await raw.query('SELECT current_user = session_user AS direct_login')).rows[0].direct_login,true);
  assert.deepEqual(await snapshot(roomId),{revision:0,receipts:0,awards:0});
  const rawInsert=`INSERT INTO game.score_events(event_id,uid,mode,game_id,kind,points)
    VALUES('unfenced', $1,$2,$3,'admin',1)`;
  const w=await raw.connect();
  try{
   const period=getPeriod(mode,Date.now());
   const key=Math.floor((period.startMs+7*3600000)/86400000);
   await w.query('SELECT pg_advisory_lock_shared($1,$2)',[ns[mode],key+900]);
   await assert.rejects(w.query(rawInsert,[player,mode,roomId]),{code:'23514'});
   await w.query('SELECT pg_advisory_unlock_shared($1,$2)',[ns[mode],key+900]);
   await w.query('SELECT pg_advisory_lock_shared($1,$2)',[ns[mode],key]);
   await assert.rejects(w.query(rawInsert.replace('kind,points)','kind,points,created_at)')
     .replace("'admin',1)","'admin',1,transaction_timestamp()-interval '1 day')"),[player,mode,roomId]),{code:'23514'});
  }finally{w.release(true);}
  let unblock,arrived,writerPid;
  const wait=new Promise(r=>unblock=r);
  const got=new Promise(r=>arrived=r);
  const decoratedWriter={query:raw.query.bind(raw),async connect(){
   const client=await raw.connect();writerPid=client.processID;
   return {release:b=>client.release(b),getTransactionStatus:()=>client.getTransactionStatus(),
    async query(sql,p){
     if(sql==='COMMIT'){arrived(client.getTransactionStatus()); await wait;}
     return client.query(sql,p);
    }};
  }};
  let closerPid,loseAck=false;const states=[];
  let simulatedClock=clocks[mode];
  const decoratedCloser={async connect(){
   const client=await closer.connect();closerPid=client.processID;
   try{await client.query("SELECT set_config('lucky.qa.archive_clock',$1,false)",[simulatedClock]);}
   catch(e){client.release(true);throw e;}
   return {release:b=>client.release(b),getTransactionStatus:()=>client.getTransactionStatus(),
    async query(sql,p){
     if(sql.includes('WITH sample AS MATERIALIZED (SELECT clock_timestamp() AS t)'))
      sql=sql.replace('clock_timestamp()',`timestamptz '${simulatedClock}'`);
     if(sql.startsWith('BEGIN')||sql==='COMMIT')states.push(client.getTransactionStatus());
     const r=await client.query(sql,p);
     if(sql.startsWith('BEGIN')||sql==='COMMIT')states.push(client.getTransactionStatus());
     if(sql==='COMMIT'&&loseAck)throw Error('fixture lost acknowledgement after the actual COMMIT');
     return r;
    }};
  }};
  const verifiedFrom=getPeriod(mode,now).startMs;
  simulatedClock=new Date(verifiedFrom+250).toISOString();
  await assert.rejects(archivePreviousCandidate(decoratedCloser,mode),{message:'ARCHIVE_EPOCH_UNVERIFIED'});
  await assert.rejects(boot.query(
   'INSERT INTO game.archive_verified_epoch VALUES($1,$2)',[mode,verifiedFrom+1]),{code:'23514'});
  await boot.query('INSERT INTO game.archive_verified_epoch VALUES($1,$2)',[mode,verifiedFrom]);
  await assert.rejects(archivePreviousCandidate(decoratedCloser,mode),{message:'ARCHIVE_PERIOD_BEFORE_VERIFIED_EPOCH'});
  const early=previousPeriod(mode,Date.parse(simulatedClock));
  const earlyKey=Math.floor((early.startMs+7*3600000)/86400000);
  const direct=await closer.connect();
  try{
   await direct.query("SELECT set_config('lucky.qa.archive_clock',$1,false)",[simulatedClock]);
   await direct.query('SELECT pg_advisory_lock($1,$2)',[ns[mode],earlyKey]);
   await assert.rejects(direct.query(
     "INSERT INTO game.leaderboard_archives(mode,period_start_ms,period_end_ms,snapshot) VALUES($1,$2,$3,'[]')",
     [mode,early.startMs,early.endMs]),/Archive period lacks verified coverage/);
  }finally{direct.release(true);}
  await assert.rejects(boot.query('UPDATE game.archive_verified_epoch SET verified_from_ms=verified_from_ms'),/epoch is immutable/);
  assert.equal((await reader.query('SELECT count(*)::int n FROM game.leaderboard_archives WHERE mode=$1',[mode])).rows[0].n,0);
  states.length=0;
  const actual=getPeriod(mode,now);
  const span=actual.endMs-actual.startMs;
  // Simulate six missed closed periods after the target while the true writer
  // retains the actual PostgreSQL clock and lock for the target data.
  simulatedClock=new Date(actual.endMs+6*span+250).toISOString();
  const catchup=()=>archivePreviousCandidate(decoratedCloser,mode,{selectedStart:verifiedFrom});
  const aggregate='SELECT score FROM game.qa_archive_ranked_totals($1,$2,$3)';
  const bounds=[mode,actual.startMs,actual.endMs];
  const read=()=>readProvisionalArchive(reader,{mode,startMs:actual.startMs});
  assert.equal((await read()).status,'missing');
  for(const role of [reader,closer]){
   await assert.rejects(role.query('SELECT display_name FROM game.players'),{code:'42501'});
   await assert.rejects(role.query('SELECT uid,points FROM game.score_events'),{code:'42501'});
   await assert.rejects(role.query('SELECT email FROM auth.users'),{code:'42501'});
  }
  await assert.rejects(reader.query(aggregate,bounds),{code:'42501'});
  const privacy=await closer.connect();
  try{
   await privacy.query("SELECT set_config('lucky.qa.archive_clock',$1,false)",[simulatedClock]);
   await assert.rejects(privacy.query(aggregate,bounds),/verified closed-period lock/);
   await privacy.query('SELECT pg_advisory_lock($1,$2)',
    [ns[mode],Math.floor((actual.startMs+7*3600000)/86400000)]);
   await assert.rejects(privacy.query(
    "INSERT INTO game.leaderboard_archives(mode,period_start_ms,period_end_ms,snapshot) VALUES($1,$2,$3,$4::jsonb)",
    [...bounds,JSON.stringify([['🥇','👤','fixture-private-identity','10']])]),/anonymous rank list/);
   await boot.query('CREATE POLICY fixture_partial_visibility ON game.score_events AS RESTRICTIVE FOR SELECT USING(false)');
   try{await assert.rejects(privacy.query(aggregate,bounds),/complete score visibility/);}
   finally{await boot.query('DROP POLICY fixture_partial_visibility ON game.score_events');}
  }finally{privacy.release(true);}

  for(const invalid of [verifiedFrom+1,actual.endMs+6*span,actual.startMs-span]){
   await assert.rejects(archivePreviousCandidate(decoratedCloser,mode,{selectedStart:invalid}),
    {message:'ARCHIVE_CATCHUP_BOUNDS'});
  }
  const outside=actual.startMs-span;
  const outsideLock=Math.floor((outside+7*3600000)/86400000);
  const stale=await closer.connect();
  try{
   await stale.query("SELECT set_config('lucky.qa.archive_clock',$1,false)",[simulatedClock]);
   await stale.query('SELECT pg_advisory_lock($1,$2)',[ns[mode],outsideLock]);
   await assert.rejects(stale.query(
    "INSERT INTO game.leaderboard_archives(mode,period_start_ms,period_end_ms,snapshot) VALUES($1,$2,$3,'[]')",
    [mode,outside,outside+span]),/catch-up outside closed bounds/);
   const open=actual.endMs+6*span;
   await stale.query('SELECT pg_advisory_lock($1,$2)',[ns[mode],Math.floor((open+7*3600000)/86400000)]);
   await assert.rejects(stale.query(
    "INSERT INTO game.leaderboard_archives(mode,period_start_ms,period_end_ms,snapshot) VALUES($1,$2,$3,'[]')",
    [mode,open,open+span]),/catch-up outside closed bounds/);
   await assert.rejects(stale.query(
    "INSERT INTO game.leaderboard_archives(mode,period_start_ms,period_end_ms,snapshot) VALUES($1,$2,$3,'[]')",
    [mode,actual.startMs,actual.endMs]),/exact exclusive period lock/);
  }finally{stale.release(true);}
  assert.equal((await reader.query("SELECT has_table_privilege(current_user,'game.leaderboard_archives','INSERT') AS write")).rows[0].write,false);
  assert.equal((await closer.query("SELECT has_table_privilege(current_user,'game.score_events','INSERT') AS write")).rows[0].write,false);
  const pending=createArchiveWriterCandidate(decoratedWriter).commitFencedTurn(params);
  pending.catch(()=>{});
  try{
   const observed=await Promise.race([got,pending.then(()=>{throw Error('Writer did not reach its commit barrier');})]);
   assert.equal(observed,'T');
   assert.deepEqual(await snapshot(roomId),{revision:0,receipts:0,awards:0});
   await assert.rejects(catchup(),{message:'ARCHIVE_GATE_BUSY'});
   assert.notEqual(writerPid,closerPid);
   assert.deepEqual((await reader.query('SELECT mode FROM game.leaderboard_archives WHERE mode=$1',[mode])).rows,[]);
  }finally{unblock();await pending;}
  assert.deepEqual(await snapshot(roomId),{revision:1,receipts:1,awards:1});
  loseAck=true;
  await assert.rejects(catchup(),{message:'ARCHIVE_COMMIT_UNKNOWN'});
  assert.deepEqual(states,['I','T','T','I']);
  await assert.rejects(raw.query('SELECT snapshot FROM game.leaderboard_archives'),{code:'42501'});
  const rows=(await reader.query('SELECT snapshot FROM game.leaderboard_archives WHERE mode=$1',[mode])).rows;
  assert.equal(rows.length,1);assert.deepEqual(rows[0].snapshot,[['🥇','👤','ผู้เล่น','10']]);
  assert.deepEqual(await read(),{status:'available',provisional:true,period:actual,rows:[['🥇','👤','ผู้เล่น','10']]});
  await assert.rejects(closer.query("UPDATE game.leaderboard_archives SET snapshot='[]' WHERE mode=$1",[mode]),{code:'42501'});
  await assert.rejects(reader.query("UPDATE game.leaderboard_archives SET snapshot='[]' WHERE mode=$1",[mode]),{code:'42501'});
  loseAck=false;
  // Lab closer advanced the boundary, but the writer still sees the real old
  // transaction clock. The published row must independently block that writer.
  await assert.rejects(createArchiveWriterCandidate(raw).commitFencedTurn({
   ...params,expectedRevision:1}),{message:'AWARD_PERIOD_NOT_OPEN'});
  assert.deepEqual(await snapshot(roomId),{revision:1,receipts:1,awards:1});
  const again=await catchup();
  assert.equal(again.startMs,verifiedFrom);
  assert.equal(again.provisional,true);
  assert.equal(again.inserted,false);
  await assert.rejects(boot.query("UPDATE game.leaderboard_archives SET snapshot='[]' WHERE mode=$1",[mode]),/Archive is append only/);
  assert.equal((await reader.query('SELECT count(*)::int n FROM game.leaderboard_archives WHERE mode=$1',[mode])).rows[0].n,1);
 });
});
