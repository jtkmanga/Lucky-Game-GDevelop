'use strict';
// Local-only, bounded performance evidence. No hosted config/DSN accepted.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const net=require('node:net'),{spawn,spawnSync}=require('node:child_process');
const {randomBytes,createHash}=require('node:crypto');
const {EventEmitter}=require('node:events');
const {createRequire}=require('node:module');
const {setTimeout:sleep}=require('node:timers/promises');
const bin=process.env.LUCKY_PG17_BIN;
const database='lucky_qa_idle_skip',login='lucky_game_server_login',observer='fixture_idle_observer';
const uuid=n=>'aaaaaaaa-0000-4000-8000-'+String(n).padStart(12,'0');
const roster=[1,2,3,4].map(uuid);
const names=['ผู้เล่นทดสอบหนึ่ง','ผู้เล่นทดสอบสอง','ผู้เล่นทดสอบสาม','ผู้เล่นทดสอบสี่'];
const roomId=uuid(9);
function section(s,start,end) {
 const i=s.indexOf(start),j=s.indexOf(end,i+start.length);
 assert.ok(i>=0 && j>i,start);
 return s.slice(i,j);
}
async function portOnLoopback(){
 const s=net.createServer();
 await new Promise((resolve,reject)=>s.once('error',reject).listen(0,'127.0.0.1',resolve));
 const {port}=s.address();
 await new Promise((resolve,reject)=>s.close(error=>error?reject(error):resolve()));
 return port;
}

test('40 event snapshots retain v12 history through cold lease transfer, award and lost COMMIT',
 {skip:bin===undefined,timeout:30000},async t=>{
  assert.ok(path.isAbsolute(bin),'set absolute local PostgreSQL 17 binaries path');
  const {Client,Pool}=require('pg');
  const appRoot=await fs.realpath(process.env.LUCKY_EVENT_WINDOW_CHECKOUT);
  const pins=require('./source-pins.json');
  for(const [rel,expected] of Object.entries(pins)){
   const b=await fs.readFile(path.join(appRoot,rel));
   assert.equal(createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex'),expected,rel);
  }
  const renderer=await fs.readFile(process.env.LUCKY_EVENT_WINDOW_V12_HTML,'utf8');
  const render=renderer.match(/localGame\?\.events\.slice\(-12\)\.reverse\(\)/)?.[0];
  assert.ok(render,'v12 renderer no longer has the expected 12-event contract');
  const visible=Function('localGame','return '+render);
  const port=await portOnLoopback(),root=await fs.mkdtemp(path.join(os.tmpdir(),'lucky-idle-receipts-tcp-'));
  const data=path.join(root,'data'), env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
  let proc,stopped,obs,pool;
  t.after(async()=>{
   await Promise.allSettled([pool?.end(),obs?.end()]);
   if(proc?.exitCode===null && proc.signalCode===null){
    proc.kill('SIGINT');
    const deadline=new AbortController();
    const timeout=sleep(2000,false,{signal:deadline.signal}).catch(()=>true);
    if(!await Promise.race([stopped.then(()=>true),timeout])){proc.kill('SIGKILL');await stopped;}
    deadline.abort();
   }
   await fs.rm(root,{recursive:true,force:true});
  });
  function run(binary,args,input) {
   const r=spawnSync(path.join(bin,binary),args,{env,input,encoding:'utf8',timeout:10000});
   assert.ifError(r.error);assert.equal(r.status,0,r.stderr);
   assert.doesNotMatch(r.stderr,/\b(?:ERROR|FATAL|PANIC):/);
   return r.stdout;
  }
  assert.match(run('postgres',['--version']),/^postgres \(PostgreSQL\) 17\./);
  run('initdb',['-D',data,'-A','reject','-U','fixture_bootstrap','--no-locale','-E','UTF8']);
  const offline=(db,sql)=>run('postgres',['--single','-D',data,'-j',db],
   sql.trim().replace(/\n[ \t]*\n/g,'\n')+'\n\n');
  offline('postgres','CREATE DATABASE '+database);
  offline(database,`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    DO $$ DECLARE n int; probe oid; BEGIN
      FOR n IN 1..10000 LOOP
        CREATE TABLE public.oid_probe(id int);
        probe := 'public.oid_probe'::regclass::oid;
        DROP TABLE public.oid_probe;
        IF probe >= 16384 THEN RETURN; END IF;
      END LOOP;
      RAISE EXCEPTION 'Expected ordinary PostgreSQL object OIDs';
    END $$;`);
  for(const file of ['001_game_private_schema.sql','002_room_lease_draft.sql','003_turn_receipts_draft.sql',
   '004_railway_runtime_access_PROPOSAL.sql','005_restricted_login_no_password.sql'])
   offline(database,await fs.readFile(path.join(appRoot,'backend/supabase',file),'utf8'));
  const pw=randomBytes(24).toString('hex'),viewPw=randomBytes(24).toString('hex');
  const readTables=['rooms','score_events','turn_receipts'];
  offline(database,`SET password_encryption='scram-sha-256';
    ALTER ROLE ${login} PASSWORD '${pw}';
    CREATE ROLE ${observer} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${viewPw}';
    GRANT USAGE ON SCHEMA game TO ${observer};
    ${readTables.map(x=>`GRANT SELECT ON game.${x} TO ${observer};
      CREATE POLICY fixture_read ON game.${x} FOR SELECT TO ${observer} USING(true);`).join('\n')}
    INSERT INTO auth.users VALUES ${roster.map(x=>"('"+x+"')").join(',')};
    `);
  await fs.writeFile(path.join(data,'pg_hba.conf'),`host ${database} ${login},${observer} 127.0.0.1/32 scram-sha-256\n`);
  proc=spawn(path.join(bin,'postgres'),['-D',data,'-h','127.0.0.1','-p',String(port),'-c','unix_socket_directories='],
   {env,stdio:['ignore','ignore','pipe']});
  stopped=new Promise(resolve=>{proc.once('close',resolve);proc.once('error',resolve);});
  let log='';
  proc.stderr.setEncoding('utf8').on('data',chunk=>{log=(log+chunk).slice(-1800);});
  const opts=(user,password)=>({host:'127.0.0.1',port,database,user,password,ssl:false,statement_timeout:2000,connectionTimeoutMillis:700});
  for(let tries=0;tries<50;tries++){
   const c=new Client(opts(observer,viewPw));
   c.on('error',()=>{});
   try{await c.connect();obs=c;break;}
   catch(error){
    await c.end();
    if(!['ECONNREFUSED','57P03'].includes(error.code))throw error;
    if(proc.exitCode!==null)break;
    await sleep(40);
   }
  }
  assert.ok(obs,'private PostgreSQL startup failed: '+log);
  await obs.query('SET default_transaction_read_only=on');
  pool=new Pool({...opts(login,pw),max:2});
  assert.deepEqual((await pool.query(`SELECT session_user AS login,
    inet_client_addr()::text AS addr,row_security_active('game.rooms') AS rooms,
    row_security_active('game.turn_receipts') AS receipts,row_security_active('game.score_events') AS scores,
    rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`)).rows,
   [{login,addr:'127.0.0.1/32',rooms:true,receipts:true,scores:true,rolsuper:false,rolbypassrls:false}]);
  const backend=path.join(appRoot,'backend');
  const from=rel=>path.join(backend,rel);
  const source=await fs.readFile(from('railway/secure-server.cjs'),'utf8');
  const Rules=require(from('railway/multi-board-rules.cjs'));
  const {requireRoomAccess}=require(from('auth/room-access.cjs'));
  const {requireRuleTransition}=require(from('railway/rule-transition-guard.cjs'));
  const overlay=path.join(root,'overlay');
  await fs.mkdir(path.join(overlay,'backend/railway'),{recursive:true});
  const srcFile=path.join(overlay,'backend/railway/secure-server.cjs');
  await fs.writeFile(srcFile,source);
  const patch=spawnSync('git',['apply',path.join(__dirname,'runtime.patch')],{cwd:overlay,env,encoding:'utf8',timeout:5000});
  assert.ifError(patch.error);assert.equal(patch.status,0,patch.stderr);
  const newer=await fs.readFile(srcFile,'utf8');
  const extract=x=>section(x,'const TURN_MS=','// Readiness reports')+
   section(x,"wss.on('connection'",'beginListening({');
  const baseline=extract(source),candidate=extract(newer);
  const {classifyRoomReconciliation}=require(from('supabase/room-reconciliation.cjs'));
  const {prepareManualRecoveryDecision}=require(from('supabase/manual-room-recovery.cjs'));
  const deterministic={...Rules,create:(names,mode)=>Rules.create(names,mode,()=>0,1)};
  const storePath=from('supabase/game-store.cjs');
  const use=createRequire(storePath);
  const moduleFixture={exports:{}};
  let loseCommit=false,lostPid,inspectedPid;
  const checkout={query:(...args)=>pool.query(...args),async connect(){
   const c=await pool.connect();
   return {async query(sql,...args){
    if(sql.startsWith('BEGIN ISOLATION LEVEL REPEATABLE READ'))inspectedPid=c.processID;
    const result=await c.query(sql,...args);
    if(sql==='COMMIT'&&loseCommit){loseCommit=false;lostPid=c.processID;throw Error('synthetic missing COMMIT acknowledgement');}
    return result;
   },release:discard=>c.release(discard)};
  }};
  Function('require','module',await fs.readFile(storePath,'utf8'))(id=>{
   if(id==='pg')return {Pool:function(){return checkout;}};
   if(id==='./pg-tls-config.cjs')return {poolConnectionOptions:()=>({})};
   return use(id);
  },moduleFixture);
  const actual=moduleFixture.exports.createRailwayStore('fixture-only');
  let now=Date.now(), logical=0,eventArrays=0;
  const latencies=[];
  const store={...actual,async commitFencedTurn(args){
   const start=performance.now();
   const revision=await actual.commitFencedTurn(args);
   latencies.push(performance.now()-start);
   logical+=Buffer.byteLength(JSON.stringify(args.game));
   eventArrays+=Buffer.byteLength(JSON.stringify(args.game.events));
   return revision;
  }};
  function worker(workerId,controller,whichRoom=roomId,rules=deterministic){
   const wss=new EventEmitter(),timers=new Map(),errors=[];
   let uuidCalls=0;
   const deps={requireRuleTransition,Date:{now:()=>now},shuttingDown:false,Rules:rules,requireRoomAccess,store,
    classifyRoomReconciliation,prepareManualRecoveryDecision,
    pilot:null,wss,MAX_CONNECTIONS:10,WebSocket:{OPEN:1},
    crypto:{randomUUID:()=>++uuidCalls===1?workerId:whichRoom,randomBytes:()=>Buffer.alloc(4),randomInt(){assert.fail('timeout must not roll');}},
    requirePlayerIdentity:async input=>{assert.ok(roster.includes(input.accessToken));return {uid:input.accessToken};},
    setTimeout(fn,delay){const key={};timers.set(key,delay);return key;},
    clearTimeout:key=>timers.delete(key),console:{error:(...args)=>errors.push(args.join(' '))}};
   const app=Function(...Object.keys(deps),controller+'\nreturn {handle,advance,rooms};')(...Object.values(deps));
   return {...app,timers,errors,async join(index,resume=false){
    const ws=Object.assign(new EventEmitter(),{readyState:1,bufferedAmount:0,packets:[],
     send(x){this.packets.push(JSON.parse(x));},close(){this.readyState=3;this.emit('close');}});
    wss.emit('connection',ws);
    await app.handle(ws,{type:'join',mode:'free',accessToken:roster[index],name:names[index],...(resume?{resumeRoomId:whichRoom}:{})});
    return ws;
   }};
  }
  const longOwner=uuid(50),legacy=worker(longOwner,baseline),sockets=[];
  for(let i=0;i<roster.length;i++)sockets.push(await legacy.join(i));
  let room=legacy.rooms.get(roomId);
  assert.ok(room);
  for(const ws of sockets)ws.close();
  const original=[];let expected=structuredClone(room.game);
  for(let i=1;i<=60;i++){
   original.push(Rules.timeout(expected));
   now=room.deadline+1;await legacy.advance(room,null);
   assert.equal(room.revision,i,legacy.errors.join(';'));
  }
  assert.equal(room.game.events.length,61);
  assert.equal(await actual.releaseRoomLease(roomId,longOwner,room.leaseEpoch),true);
  const owner=uuid(51),app=worker(owner,candidate);
  const cold=await app.join(1,true);
  const initial=cold.packets.at(-1);
  assert.deepEqual([initial.event.type,initial.seat,initial.revision],['resume',1,60]);
  assert.deepEqual(initial.game.events,expected.events.slice(-40));
  assert.deepEqual(visible(initial.game),visible(expected));
  assert.deepEqual((await actual.loadRoom(roomId)).game_state,expected);
  room=app.rooms.get(roomId);assert.ok(room);
  cold.close();
  const sample=async()=>{
   const r=(await obs.query(`SELECT
    (SELECT count(*)::int FROM game.turn_receipts) AS receipts,
    (SELECT count(*)::int FROM game.turn_receipts WHERE event_type='timeout' AND roll IS NULL
      AND award_events='[]'::jsonb) AS skip_receipts,
    (SELECT count(*)::int FROM game.score_events) AS awards,
    (SELECT revision::int FROM game.rooms WHERE room_id=$1) AS revision,
    pg_relation_size('game.turn_receipts')::int AS receipt_heap_bytes,
    pg_indexes_size('game.turn_receipts')::int AS receipt_index_bytes,
    pg_total_relation_size('game.turn_receipts')::int AS receipt_total_bytes,
    pg_total_relation_size('game.rooms')::int AS rooms_total_bytes`,[roomId])).rows[0];
   assert.equal(r.receipts,room.revision);assert.equal(r.skip_receipts,r.receipts);
   assert.equal(r.revision,r.receipts);assert.equal(r.awards,0);
   const sorted=latencies.slice().sort((a,b)=>a-b);
   const percentile=p=>sorted.length?+sorted[Math.ceil(sorted.length*p)-1].toFixed(3):null;
   return {...r,state_json_input_bytes:logical,event_arrays_input_bytes:eventArrays,
    latest_game_json_bytes:Buffer.byteLength(JSON.stringify(room.game)),
    loopback_transaction_p50_ms:percentile(.50),loopback_transaction_p95_ms:percentile(.95),
    loopback_transaction_p99_ms:percentile(.99)};
  };
  const rows=[await sample()];
  for(let i=61;i<=720;i++){
   original.push(Rules.timeout(expected));
   now=room.deadline+1;
   await app.advance(room,null);
   assert.equal(room.revision,i,app.errors.join(';'));
   assert.equal(room.deadline-now,20000);
   assert.equal(room.game.events.length,40);
   assert.deepEqual(visible(room.game),visible(expected));
   if(i===180||i===720)rows.push(await sample());
  }
  assert.deepEqual(room.game,{...expected,events:expected.events.slice(-40)});
  assert.equal(await actual.releaseRoomLease(room.id,owner,room.leaseEpoch),true);
  const newOwner=uuid(52),fresh=worker(newOwner,candidate);
  const freshSocket=await fresh.join(1,true),result=freshSocket.packets.at(-1);
  assert.deepEqual([result.roomId,result.revision,result.seat,result.event.type],[roomId,720,1,'resume']);
  assert.deepEqual(result.game,room.game);
  const seq=await obs.query(`SELECT revision::int,previous_revision::int,
     game_state->'events'->-1 AS exact_text, outcome, roll
     FROM game.turn_receipts WHERE room_id=$1 ORDER BY revision`,[roomId]);
  assert.equal(seq.rowCount,720);
  seq.rows.forEach((r,i)=>assert.deepEqual(r,{revision:i+1,previous_revision:i,exact_text:original[i],outcome:{},roll:null}));
  room=fresh.rooms.get(roomId);
  assert.equal(room.game.gift,12);
  now=room.deadline-100;
  for(let i=0;i<4;i++){await fresh.advance(room,6);assert.equal(room.revision,721+i);}
  assert.equal(room.game.current,0);
  const beforeLost=structuredClone(room.game),committed=structuredClone(room.game);
  const outcome=Rules.turn(committed,6,()=>0);
  assert.equal(outcome.reward,10);
  committed.events=committed.events.slice(-40);
  const packetCount=freshSocket.packets.filter(x=>x.type==='state').length;
  loseCommit=true;await fresh.advance(room,6);
  assert.equal(loseCommit,false);
  assert.equal(room.halted,true);
  assert.equal(room.revision,724);
  assert.deepEqual(room.game,beforeLost);
  assert.equal(freshSocket.packets.filter(x=>x.type==='state').length,packetCount);
  assert.notEqual(inspectedPid,lostPid);
  const line=fresh.errors.find(x=>x.startsWith('AMBIGUOUS_COMMIT_RECONCILIATION '));
  assert.ok(line,fresh.errors.join(' | '));
  const forensic=JSON.parse(line.split(' ').slice(1).join(' '));
  assert.equal(forensic.classification,'COMMIT_EVIDENCE_CONSISTENT');
  assert.equal(forensic.receiptStatus,'MATCHED');
  const evidence=await actual.readRoomAndAwards(roomId,724);
  assert.deepEqual(evidence.room.game_state,committed);
  assert.deepEqual(evidence.receipts[0].game_state,committed);
  assert.deepEqual(evidence.receipts[0].outcome,outcome);
  assert.equal(evidence.ledger.length,1);
  assert.deepEqual([evidence.ledger[0].kind,evidence.ledger[0].points],['lucky_box',10]);
  await fresh.advance(room,6);
  assert.equal(Number((await actual.loadRoom(roomId)).revision),725);
  // Independent controlled near-win checkpoint; does not simulate a whole match.
  const winRoom=uuid(10),winOwner=uuid(53),seed=structuredClone(expected);
  seed.players[seed.current].pos=99;
  assert.equal(await actual.initializeRoom({roomId:winRoom,mode:'free',
    seats:names.map((name,i)=>({name,uid:roster[i]})),game:seed,deadlineMs:now+20000,ownerId:winOwner}),1);
  const finish=worker(winOwner,candidate,winRoom);
  const finisher=await finish.join(0,true);
  await finish.advance(finish.rooms.get(winRoom),1);
  const finishRead=await actual.readRoomAndAwards(winRoom,0);
  assert.equal(finishRead.room.status,'finished');
  assert.equal(finishRead.room.game_state.events.length,40);
  assert.deepEqual(finishRead.room.game_state,finishRead.receipts[0].game_state);
  assert.deepEqual(finishRead.receipts[0].game_state.events.slice(-2),finishRead.receipts[0].outcome.events);
  assert.deepEqual(finishRead.ledger.map(x=>[x.kind,x.points]),[['win',10]]);
  assert.deepEqual(visible(finisher.packets.at(-1).game),visible(finishRead.room.game_state));
  t.diagnostic(JSON.stringify({checkpoints:rows,reconnect_packet_json_bytes:Buffer.byteLength(JSON.stringify(result)),
    exact_idle_text_receipts:720,committed_bonus_rows:1,committed_win_rows:1,lost_ack:'matched without replay'}));
 });
