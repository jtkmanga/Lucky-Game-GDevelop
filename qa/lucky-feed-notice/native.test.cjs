'use strict';
// Local-only, bounded performance evidence. No hosted config/DSN accepted.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const net=require('node:net'),{spawn,spawnSync}=require('node:child_process');
const {randomBytes,createHash}=require('node:crypto');
const {EventEmitter}=require('node:events');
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

test('native two-observer gap retains one committed Lucky notice and latest board',
 {skip:bin===undefined,timeout:30000},async t=>{
  assert.ok(path.isAbsolute(bin),'set absolute local PostgreSQL 17 binaries path');
  const {Client,Pool}=require('pg');
  const appRoot=await fs.realpath(process.env.LUCKY_FEED_SCHEMA_CHECKOUT);
  const pin=await fs.realpath(process.env.LUCKY_FEED_PRIVATE_CHECKOUT);
  const pins=require('./source-pins.json');
  for(const [rel,expected] of Object.entries(pins)){
   const b=await fs.readFile(path.join(rel.endsWith('.sql')?appRoot:pin,rel));
   assert.equal(createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex'),expected,rel);
  }
  const port=await portOnLoopback(),root=await fs.mkdtemp(path.join(os.tmpdir(),'lg-feed-notice-'));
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
    INSERT INTO game.players(uid,display_name,name_key) VALUES ${roster.map((x,i)=>"('"+x+"','Tester "+i+"','tester-"+i+"')").join(',')};
    `);
  offline(database,'ALTER SCHEMA game RENAME TO lg_p5p_game;');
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
    inet_client_addr()::text AS addr,row_security_active('lg_p5p_game.rooms') AS rooms,
    row_security_active('lg_p5p_game.turn_receipts') AS receipts,row_security_active('lg_p5p_game.score_events') AS scores,
    rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`)).rows,
   [{login,addr:'127.0.0.1/32',rooms:true,receipts:true,scores:true,rolsuper:false,rolbypassrls:false}]);
  const nodeDir='backend/railway/';
  const feedPath=nodeDir+'remote-room-feed.cjs',serverPath=nodeDir+'secure-server.cjs';
  const overlay=path.join(root,'overlay');
  await fs.mkdir(path.join(overlay,nodeDir),{recursive:true});
  for(const name of [feedPath,serverPath])await fs.copyFile(path.join(pin,name),path.join(overlay,name));
  const patch=spawnSync('git',['apply',path.join(__dirname,'server.patch')],{cwd:overlay,env,encoding:'utf8',timeout:5000});
  assert.ifError(patch.error);assert.equal(patch.status,0,patch.stderr);
  const Rules=require(path.join(pin,nodeDir,'multi-board-rules.cjs'));
  const guard=require(path.join(pin,nodeDir,'rule-transition-guard.cjs')).requireRuleTransition;
  const {createRoomLeaseStore}=require(path.join(pin,'backend/supabase/room-lease-store.cjs'));
  const leases=createRoomLeaseStore(pool);
  const renderer=await fs.readFile(process.env.LUCKY_FEED_V12_HTML,'utf8');
  const prepared=require('./wire-ui.cjs').wire(renderer);
  const from=async(dir)=>({roomFeed:require(path.join(dir,feedPath)).makeRoomFeedReader(pool,{recover:true}),
   makeFeed:require(path.join(dir,feedPath)).makeRoomFeedReader,
   source:await fs.readFile(path.join(dir,serverPath),'utf8')});
  const baseline=await from(overlay),original=await from(pin);
  const gatedRoot=path.join(root,'gated');
  await fs.mkdir(path.join(gatedRoot,nodeDir),{recursive:true});
  for(const name of [feedPath,serverPath])await fs.copyFile(path.join(overlay,name),path.join(gatedRoot,name));
  const gate=spawnSync('git',['apply',path.join(__dirname,'gift-eligibility.patch')],{cwd:gatedRoot,env,encoding:'utf8',timeout:5000});
  assert.ifError(gate.error);assert.equal(gate.status,0,gate.stderr);
  const patched=await from(gatedRoot);
  function listener({roomFeed,source},rid,uid){
   const frames=[],observers=new Map();
   const ws={readyState:1,bufferedAmount:0,close(){this.readyState=3;}};
   const verify=({game})=>{Rules.assertRoomBoard(game);return game;};
   let lastRows,clock=0;
   const wrapped={...roomFeed,async batch(entries){lastRows=await roomFeed.batch(entries);return lastRows;}};
   const deps={store:{readRemoteRoomFeed:wrapped},WebSocket:{OPEN:1},shuttingDown:false,observers,
    observerSlots:{acquire:()=>()=>{}},startSeats:new Map(),sharedQueue:null,
    verifiedRoomSnapshot:verify,send:(ws,p)=>frames.push(p),scheduleObservation:()=>{},
    retireOtherObserver:()=>{},recoverForObserver:()=>assert.fail('no expired lease during polls'),
    performance:{now:()=>clock+=1000},OBSERVE_INTERVAL_MS:180,FORMING_PROBE_MS:45};
   const app=Function(...Object.keys(deps),
    'let observeTimer,observeAt,observeBusy=false,nextRegularObserve=0,nextFormingProbe=0;\n'+
    section(source,'async function runObservation','function retireOtherObserver')+
    section(source,'async function attachRemoteRoom','async function bindRollSocket')+
    '\nreturn {attach:attachRemoteRoom,poll:runObservation};')(...Object.values(deps));
   return {frames,async open(){
    assert.equal(await app.attach(ws,uid,rid,'resume',()=>true),true);
   },async poll(){
    await app.poll();
    assert.equal(lastRows.length,1);
    return lastRows[0];
   }};

  }
  function ui(html){
   const prefix=html.includes('let luckyNotifiedRoom=null;')?'let luckyNotifiedRoom=null;':'function onlineApplyMessage(msg){';
   const source=section(html,prefix,'async function onlineConnect');
   const calls=[],els=new Map(),noop=()=>{};
   const deps={state:{},luckyBoardLayout:g=>g.board,
    luckyRenderBoardArt:noop,stopClock:noop,renderBoard:noop,refreshLocal:noop,onlineShowControls:noop,onlineClock:noop,navigate:noop,
    $:id=>{if(!els.has(id))els.set(id,{});return els.get(id);},toast:x=>calls.push(['toast',x]),
    luckyEndOnline:()=>assert.fail('unexpected board rejection'),showResult:(kind,p,points)=>calls.push([kind,p.id,points])};
   const sink=Function(...Object.keys(deps),
    'let onlineActive,onlineSeat,onlineRoomId,onlineDeadline,luckySeenRoomBoard,localGame;\n'+source+
    '\nreturn {apply:onlineApplyMessage,state:()=>({localGame,onlineDeadline,onlineSeat})};')(...Object.values(deps));
   return {...sink,calls};
  }
  async function scenario(n,handover){
   const rid=uuid(100+n),owner=uuid(201),newOwner=uuid(202);
   const game=Rules.create(names,'free',()=>0,1);
   if(handover)for(let i=0;i<44;i++)Rules.timeout(game);
   game.players[0].pos=11;
   const rosterJson=JSON.stringify(roster.map((uid,i)=>({uid,name:names[i]})));
   let deadline=Date.now()+20000;
   await pool.query(`INSERT INTO lg_p5p_game.rooms(room_id,mode,seats,game_state,deadline_ms,status,lease_owner,lease_epoch,lease_until)
     VALUES($1,'free',$2,$3,$4,'playing',$5,1,clock_timestamp()+interval '30 seconds')`,[rid,rosterJson,JSON.stringify(game),deadline,owner]);
   const remote=listener(patched,rid,roster[0]),other=listener(patched,rid,roster[1]),old=listener(original,rid,roster[0]);
   const contiguous=listener(patched,rid,roster[0]);
   await Promise.all([remote.open(),other.open(),old.open(),contiguous.open()]);
   const screen=ui(prepared),otherScreen=ui(prepared),oldScreen=ui(renderer),direct=ui(prepared);
   direct.apply(contiguous.frames[0]);
   for(const [s,o] of [[screen,remote],[otherScreen,other],[oldScreen,old]])s.apply(o.frames[0]);
   async function commit(expectedRevision,ownerId,leaseEpoch,dice){
    const before=structuredClone(game),actorIndex=game.current;
    const outcome=dice===null?(Rules.timeout(game),{}):Rules.turn(game,dice,()=>0);
    const awards=outcome.reward?[{eventId:rid+':lucky',gameId:rid,mode:'free',uid:roster[actorIndex],kind:'lucky_box',points:outcome.reward}]:[];
    const receipt={type:dice===null?'timeout':'roll',actorIndex,dice,outcome};
    guard(before,game,receipt,awards);
    if(handover)game.events=game.events.slice(-40);
    deadline+=20000;
    assert.equal(await leases.commitFencedTurn({roomId:rid,ownerId,leaseEpoch,expectedRevision,game,awards,receipt,deadlineMs:deadline}),expectedRevision+1);
   }
   await commit(0,owner,1,1);
   assert.equal((await contiguous.poll()).lucky_notice,null);
   const first=contiguous.frames.at(-1);
   assert.equal(first.event.type,'roll');
   direct.apply(first);direct.apply(first);
   assert.deepEqual(direct.calls,[['lucky',0,10]]);
   if(handover){
    assert.equal(await leases.release(rid,owner,1),true);
    assert.equal((await leases.acquire(rid,newOwner)).leaseEpoch,2);
   }
   // No listener polled after the Luck at 1; it sees only the stable snapshot at 2.
   await commit(1,handover?newOwner:owner,handover?2:1,null);
   const [row,foreign]=await Promise.all([remote.poll(),other.poll(),old.poll()]);
   assert.deepEqual(row.lucky_notice,{revision:'1',points:10});
   assert.equal(foreign.lucky_notice,null);
   const f=remote.frames.at(-1);
   assert.equal(f.event.type,handover?'resume':'timeout');
   assert.deepEqual(f.committedLucky,{revision:1,points:10});
   assert.equal(f.revision,2);assert.equal(f.deadline,deadline);
   assert.deepEqual(f.game,game);
   assert.equal(Object.hasOwn(other.frames.at(-1),'committedLucky'),false);
   screen.apply(f);screen.apply(f); // duplicate delivery must not duplicate the dialog
   otherScreen.apply(other.frames.at(-1));oldScreen.apply(old.frames.at(-1));
   assert.deepEqual(screen.calls,[['lucky',0,10]]);assert.deepEqual(otherScreen.calls,[]);assert.deepEqual(oldScreen.calls,[]);
   assert.equal(oldScreen.state().localGame.players[0].score,10);
   assert.equal(screen.state().onlineDeadline,deadline);
   const repeated=await remote.poll();assert.equal(repeated.lucky_notice,null);
   assert.equal(remote.frames.length,2);
   const fresh=listener(patched,rid,roster[0]);await fresh.open();
   assert.equal(fresh.frames[0].revision,2);assert.equal(Object.hasOwn(fresh.frames[0],'committedLucky'),false);
   const ledger=(await obs.query('SELECT uid,kind,points FROM lg_p5p_game.score_events WHERE game_id=$1',[rid])).rows;
   assert.deepEqual(ledger,[{uid:roster[0],kind:'lucky_box',points:10}]);
   const receipts=(await obs.query('SELECT revision::int,event_type FROM lg_p5p_game.turn_receipts WHERE room_id=$1 ORDER BY revision',[rid])).rows;
   assert.deepEqual(receipts,[{revision:1,event_type:'roll'},{revision:2,event_type:'timeout'}]);
   if(handover){
    assert.equal(f.game.events.length,40);
    const readPast=async()=>{
     const rows=await patched.roomFeed.batch([{uid:roster[0],roomId:rid,since:'0'}]);assert.equal(rows.length,1);return rows[0];
    };
    for(let rev=2;rev<32;rev++)await commit(rev,newOwner,2,null);
    assert.deepEqual((await readPast()).lucky_notice,{revision:'1',points:10});
    await commit(32,newOwner,2,null);
    assert.equal((await readPast()).lucky_notice,null);
   }
  }
  await scenario(1,false);
  await scenario(2,true);
  if(process.env.LUCKY_FEED_BATCH_PLAN==='1'){
   const {measureBatchPlan}=require('./batch-plan.cjs');
   const evidence=await measureBatchPlan({pool,Rules,uuid,names,
    baseline:baseline.makeFeed,opt:patched.makeFeed});
   t.diagnostic('LUCKY_FEED_PLAN '+JSON.stringify(evidence));
  }
  t.diagnostic('2 native scenarios; missed revision after ordinary poll and across lease change; single award/notice only to intended seat; direct roll dedup; no fresh replay; 32-revision edge; 40-entry snapshot');
 });
