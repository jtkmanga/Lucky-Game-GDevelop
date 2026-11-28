'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {Pool}=require('pg');
const {fork}=require('node:child_process');
const {randomBytes}=require('node:crypto');
const {scopeConfig,verifyWriter}=require('../../backend/railway/staging-free4-scope.cjs');
const {rosterDigest,REF}=require('../../backend/railway/staging-free4-preflight.cjs');
const {once,EventEmitter}=require('node:events');
const {WebSocket}=require('ws');
const {setTimeout:delay}=require('node:timers/promises');
const db=new URL(process.env.LUCKY_QA_DATABASE_URL);
assert.equal(db.hostname,'127.0.0.1');assert.equal(db.pathname,'/lucky_queue_qa');
const uid=n=>'00000000-0000-4000-8000-'+String(n+1).padStart(12,'0');

async function within(p,ms,label){
 const ac=new AbortController();
 try{return await Promise.race([p,delay(ms,null,{signal:ac.signal}).then(()=>{throw Error(label);})]);}
 finally{ac.abort();}
}
async function fixture(t,{size=5,offset=0}={}){
 const tickets=Array.from({length:size},()=>randomBytes(32).toString('hex'));
 const pool=new Pool({connectionString:db.toString()});
 t.after(()=>pool.end());
 const ids=tickets.map((_,i)=>uid(offset+i));
 const cfg={roomId:uid(90),bindingId:uid(91),roster:ids.slice(0,4),cutoffMs:Date.now()+8500};
 await pool.query('INSERT INTO auth.users SELECT unnest($1::uuid[])',[ids]);
 await pool.query(`INSERT INTO game.players(uid,display_name,name_key)
 SELECT uid,'Fixed QA '||n,'fixed qa '||n FROM unnest($1::uuid[]) WITH ORDINALITY x(uid,n)`,[ids]);
 await pool.query(`INSERT INTO qa_p5_scope.binding(project_ref,room_id,binding_id,roster_hash,cutoff_ms,roster)
 VALUES($1,$2,$3,$4,$5,$6)`,[REF,cfg.roomId,cfg.bindingId,rosterDigest(cfg.roster),cfg.cutoffMs,cfg.roster]);
 await pool.query("INSERT INTO game.rooms(room_id,mode,seats,game_state,status) VALUES($1,'free','[]','{}','closed')",[uid(120)]);
 const root=path.resolve(__dirname,'../..');
 async function worker({override={},expectedFailure=null}={}){
  const child=fork(path.join(root,'railway-runtime/backend/railway/secure-server.cjs'),[],{
   execArgv:['--require',path.join(__dirname,'preload.cjs')],
   env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,PORT:'0',DATABASE_URL:process.env.LUCKY_QA_WORKER_URL,LUCKY_QA_WORKER_URL:process.env.LUCKY_QA_WORKER_URL,
    LUCKY_QA_SCOPE_JSON:JSON.stringify({...cfg,...override}),LUCKY_QA_TICKETS:JSON.stringify(Object.fromEntries(tickets.map((ticket,i)=>[ticket,uid(offset+i)])))},
   stdio:['ignore','pipe','pipe','ipc']
  });
  const end=once(child,'exit');let log='';
  for(const stream of [child.stderr,child.stdout])stream.on('data',x=>{log=(log+x).slice(-3000);});
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await within(end,3500,'shutdown timeout').catch(()=>child.kill('SIGKILL'));}await end;});
  if(expectedFailure){
   let listened=false;
   child.on('message',m=>{if(m.port)listened=true;});
   const [code]=await within(end,4000,'invalid worker did not fail closed');
   assert.equal(code,1);assert.equal(listened,false);assert.match(log,new RegExp(expectedFailure));
   return;
  }
  const [{port}]=await within(Promise.race([once(child,'message'),end.then(()=>{throw Error(log);})]),5000,'listener missing');
  assert.equal((await fetch('http://127.0.0.1:'+port+'/health',{signal:AbortSignal.timeout(1800)})).status,200);
  return {port,pid:child.pid,log:()=>log,stop:async()=>{child.kill('SIGTERM');await within(end,4000,'worker did not stop');}};
 }
 async function connect(w,i){
  const ws=new WebSocket('ws://127.0.0.1:'+w.port+'/ws');
  t.after(()=>ws.terminate());ws.on('error',()=>{});
  const msgs=[],e=new EventEmitter();
  ws.on('message',x=>{msgs.push(JSON.parse(x));e.emit('changed');});
  await within(once(ws,'open'),3000,'could not open /ws');
  return {ws,msgs,send:msg=>ws.send(JSON.stringify(msg)),join:room=>ws.send(JSON.stringify({
   type:'join',mode:'free',name:'QA '+offset+' '+i,accessToken:tickets[i],...(room?{resumeRoomId:room}:{})
  })),wait:async(predicate,ms=4000)=>{
   if(msgs.some(predicate))return msgs.find(predicate);
   let cb;const p=new Promise(resolve=>{cb=()=>{const msg=msgs.find(predicate);if(msg)resolve(msg);};e.on('changed',cb);});
   try{return await within(p,ms,'packet not received for player '+i+': '+JSON.stringify(msgs.map(m=>[m.type,m.event?.type,m.revision]).slice(-10)));}
   finally{e.off('changed',cb);}
  }};
 }
 const a=await worker(),b=await worker();assert.notEqual(a.pid,b.pid);
 return {a,b,pool,connect,worker,cfg};
}



test('packaged two-listener fixed-room Free4 uses dedicated writer; expiry shuts both listeners and DB writes', {timeout:18000},async t=>{
 const {a,b,pool,connect,cfg,worker}=await fixture(t);
 const writer=new (require('pg').Client)(process.env.LUCKY_QA_WORKER_URL);
 await writer.connect(); t.after(()=>writer.end());
 await verifyWriter(writer,scopeConfig(cfg));
 await worker({override:{bindingId:uid(88)},expectedFailure:'P5_SCOPE_MARKER_MISMATCH'});
 await pool.query('CREATE POLICY p5_fixture_drift ON qa_roll_relay.commands FOR SELECT TO PUBLIC USING(false)');
 try{await assert.rejects(verifyWriter(writer,scopeConfig(cfg)),{code:'P5_SCOPE_POLICY_DRIFT'});}
 finally{await pool.query('DROP POLICY p5_fixture_drift ON qa_roll_relay.commands');}
 assert.equal((await writer.query('SELECT count(*)::int n FROM game.rooms')).rows[0].n,0);
 assert.equal((await writer.query('SELECT count(*)::int n FROM game.players')).rows[0].n,4);
 await assert.rejects(writer.query("INSERT INTO qa_durable_match.waiting(uid,mode,generation,expires_at) VALUES($1,'free',$2,clock_timestamp()+interval '1 second')",[uid(4),uid(80)]),{code:'42501'});
 const outsider=await connect(b,4); outsider.join();await outsider.wait(m=>m.type==='error');
 const sockets=[];
 for(let i=0;i<4;i++){
  const c=await connect(i%2?a:b,i);sockets.push(c);c.join();
  if(i<3)await c.wait(x=>x.type==='waiting');
 }
 const joined=await Promise.all(sockets.map(c=>c.wait(m=>m.event?.type==='start',4500)
  .catch(e=>{throw Error(e.message+' | '+a.log()+' | '+b.log());})));
 assert.deepEqual(joined.map(x=>[x.roomId,x.seat]),[0,1,2,3].map(i=>[cfg.roomId,i]));
 const steady=Date.now();
 await delay(125);
 for(let actor=0;actor<4;actor++){
  sockets[actor].send({type:'roll'});
  const rev=actor+1;
  const packets=await Promise.all(sockets.map(c=>c.wait(m=>m.event?.type==='roll'&&m.revision===rev,3200)
    .catch(e=>{throw Error(e.message+' | '+a.log()+' | '+b.log());})));
  assert.equal(packets[0].event.actor,actor);
  packets.forEach((m,i)=>{assert.equal(m.seat,i);assert.deepEqual(m.game,packets[0].game);});
 }
 const rollCycleMs=Date.now()-steady;
 const live=await pool.query('SELECT room_id,revision::int FROM game.rooms ORDER BY revision');
 assert.deepEqual(live.rows,[{room_id:uid(120),revision:0},{room_id:cfg.roomId,revision:4}]);
 const closing=sockets.map(c=>once(c.ws,'close'));
 const ends=await within(Promise.all(closing),Math.max(1000,cfg.cutoffMs-Date.now()+1600),'deadline did not close live sockets');
 assert.deepEqual(ends.map(x=>x[0]),[4001,4001,4001,4001]);
 for(const w of [a,b])assert.equal((await fetch('http://127.0.0.1:'+w.port+'/health',{signal:AbortSignal.timeout(1000)})).status,503);
 assert.equal((await writer.query('SELECT count(*)::int n FROM game.rooms')).rows[0].n,0);
 assert.equal((await writer.query('UPDATE game.rooms SET revision=5 WHERE room_id=$1',[cfg.roomId])).rowCount,0);
 await assert.rejects(writer.query("INSERT INTO qa_durable_match.waiting(uid,mode,generation,expires_at) VALUES($1,'free',$2,clock_timestamp()+interval '1 second')",[uid(0),uid(81)]),{code:'42501'});
 await assert.rejects(writer.query('SELECT * FROM game.score_events'),{code:'42501'});
 const counts=await pool.query(`SELECT (SELECT count(*)::int FROM game.turn_receipts WHERE room_id=$1) receipts,
 (SELECT count(*)::int FROM game.score_events) scores,(SELECT count(*)::int FROM qa_roll_relay.commands) commands`,[cfg.roomId]);
 assert.deepEqual(counts.rows,[{receipts:4,scores:0,commands:0}]);
 const p=await pool.connect();
 try{
  await p.query('BEGIN');
  for(const table of ['qa_roll_relay.connections','qa_durable_match.seats','game.turn_receipts','game.rooms'])
   await p.query('DELETE FROM '+table+' WHERE room_id=$1',[cfg.roomId]);
  await p.query('DELETE FROM qa_p5_scope.binding WHERE room_id=$1',[cfg.roomId]);
  await p.query('COMMIT');
 }catch(e){await p.query('ROLLBACK');throw e;}finally{p.release();}
 assert.deepEqual((await pool.query('SELECT room_id,revision::int FROM game.rooms')).rows,[{room_id:uid(120),revision:0}]);
 assert.equal((await pool.query('SELECT count(*)::int n FROM qa_p5_scope.binding')).rows[0].n,0);
 t.diagnostic('scoped Free4 2+2 / four roll receipts / zero score, 4-roll sync '+rollCycleMs+'ms; real cutoff and guarded local cleanup');
});
