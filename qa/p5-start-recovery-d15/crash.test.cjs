'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {Pool}=require('pg');
const {fork}=require('node:child_process');
const {randomBytes}=require('node:crypto');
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
 await pool.query('INSERT INTO auth.users SELECT unnest($1::uuid[])',[tickets.map((_,i)=>uid(offset+i))]);
 const root=path.resolve(__dirname,'../..');
 async function worker(phase='off'){
  const child=fork(path.join(root,'railway-runtime/backend/railway/secure-server.cjs'),[],{
   execArgv:['--require',path.join(__dirname,'preload.cjs')],
   env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,PORT:'0',DATABASE_URL:process.env.LUCKY_QA_WORKER_URL,LUCKY_QA_WORKER_URL:process.env.LUCKY_QA_WORKER_URL,
    LUCKY_QA_STOP_ALLOC:phase,LUCKY_QA_TICKETS:JSON.stringify(Object.fromEntries(tickets.map((ticket,i)=>[ticket,uid(offset+i)])))},
   stdio:['ignore','pipe','pipe','ipc']
  });
  const end=once(child,'exit');let log='';
  for(const stream of [child.stderr,child.stdout])stream.on('data',x=>{log=(log+x).slice(-3000);});
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await within(end,3500,'shutdown timeout').catch(()=>child.kill('SIGKILL'));}await end;});
  const [{port}]=await within(Promise.race([once(child,'message'),end.then(()=>{throw Error(log);})]),5000,'listener missing');
  assert.equal((await fetch('http://127.0.0.1:'+port+'/health',{signal:AbortSignal.timeout(1800)})).status,200);
  const event=async op=>{
   let listener;
   const pending=new Promise(resolve=>{
    listener=m=>{if(m?.op===op)resolve(m);};
    child.on('message',listener);
   });
   try{return await within(pending,5000,'worker command timeout: '+op);}
   finally{child.off('message',listener);}
  };
  const command=async(op,data={})=>{
   const pending=event(op);child.send({op,...data});
   const result=await pending;
   assert.equal(result.op,op);return result;
  };
  return {port,pid:child.pid,log:()=>log,command,event,kill:async()=>{child.kill('SIGKILL');const [,signal]=await within(end,4000,'kill timeout');assert.equal(signal,'SIGKILL');},dead:()=>within(end,9000,'child did not stop after allocation'),stop:async()=>{child.kill('SIGTERM');await within(end,4000,'worker did not stop');}};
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
 return {pool,connect,worker};
}


async function lostWorker(t,phase,offset){
 const {pool,connect,worker}=await fixture(t,{size:4,offset});
 const a=await worker(phase);
 for(let i=0;i<4;i++){
  const c=await connect(a,i);c.join();
  if(i<3)await c.wait(m=>m.type==='waiting');
 }
 const ended=await a.dead();
 assert.equal(ended[1],'SIGKILL');
 const rows=async()=> (await pool.query(`SELECT room_id,revision::int,deadline_ms,lease_until,lease_epoch::int
  FROM game.rooms WHERE status='playing' AND seats @> jsonb_build_array(jsonb_build_object('uid',$1::text))`,[uid(offset)])).rows;
 return {pool,connect,worker,rows};
}
async function allJoin(connect,servers,manualRoom=null){
 const sockets=[];
 for(let i=0;i<4;i++){
  const c=await connect(servers[i%servers.length],i);sockets.push(c);c.join(manualRoom);
 }
 const packets=await Promise.all(sockets.map(c=>c.wait(m=>['start','resume'].includes(m.event?.type),6500)));
 return {sockets,packets};
}
test('crash before allocator COMMIT leaves no room; rejoin creates one room only', {timeout:18000},async t=>{
 const {pool,connect,worker,rows}=await lostWorker(t,'before',880);
 assert.deepEqual(await rows(),[]);
 const b=await worker(),r=await allJoin(connect,[b]);
 const found=(await rows())[0];
 assert.ok(found.deadline_ms);
 assert.deepEqual(r.packets.map(p=>p.roomId),Array(4).fill(found.room_id));
 assert.equal(new Set(r.packets.map(p=>p.seat)).size,4);
 assert.equal(found.revision,0);
 // Separate the native fixtures cleanly so the next worker tests only its
 // own pending room. No production/database-hosting operation.
 await pool.query("UPDATE game.rooms SET status='closed',deadline_ms=NULL,lease_owner=NULL,lease_until=NULL WHERE room_id=$1",[found.room_id]);
});
test('crash after allocator COMMIT does not burn first turn past real lease expiry; same room resumes across two workers', {timeout:59000},async t=>{
 const {pool,connect,worker,rows}=await lostWorker(t,'after',980);
 const old=(await rows())[0];
 assert.ok(old);assert.equal(old.revision,0);assert.equal(old.deadline_ms,null);
 const count=async()=> (await pool.query('SELECT count(*)::int n FROM game.turn_receipts WHERE room_id=$1',[old.room_id])).rows[0].n;
 assert.equal(await count(),0);
 // Do not edit the old lease or clock. Wait past the original 30-second
 // lease, also past the normal 20-second first-turn interval.
 const wait=Math.max(0,new Date(old.lease_until).getTime()-Date.now()+170);
 assert.ok(wait>=20000&&wait<=31000);
 await delay(wait);
 const orphan=(await rows())[0];
 assert.equal(orphan.deadline_ms,null);assert.equal(orphan.revision,0);assert.equal(await count(),0);
 const b=await worker(),c=await worker();
 
 // Reconnect only three at first. The application must bind real sockets,
 // but no deadline is armed and no early snapshot reaches them.
 const sockets=[];
 for(let i=0;i<3;i++){const p=await connect(i%2?c:b,i);sockets.push(p);p.join();}
 await delay(750);
 assert.equal((await rows())[0].deadline_ms,null);
 assert.equal(sockets.some(s=>s.msgs.some(m=>m.type==='state')),false);
 const before=Date.now();
 const fourth=await connect(c,3);sockets.push(fourth);fourth.join(old.room_id);
 const p=await Promise.all(sockets.map(s=>s.wait(m=>m.type==='state',7000)));
 assert.equal(p[3].event.type,'resume');
 assert.equal(new Set(p.map(x=>x.seat)).size,4);
 assert.deepEqual(p.map(x=>x.roomId),Array(4).fill(old.room_id));
 assert.ok(p.every(x=>x.revision===0&&x.deadline===p[0].deadline));
 assert.ok(p[0].deadline>=before+19500&&p[0].deadline<before+26000);
 const picked=(await rows())[0];
 assert.ok(picked.lease_epoch>old.lease_epoch);
 const time=Date.now()-before;
 await delay(120);
 sockets[p.findIndex(x=>x.seat===0)].send({type:'roll'});
 const first=await Promise.all(sockets.map(s=>s.wait(x=>x.event?.type==='roll',4500)));
 assert.ok(first.every(x=>x.roomId===old.room_id&&x.revision===1&&x.event.actor===0));
 assert.equal(await count(),1);
 assert.equal((await rows()).length,1);
 t.diagnostic('real orphan wait '+wait+'ms, room/seat unchanged; fourth rejoin-to-start '+time+'ms, full first deadline and exactly one first roll');
});

async function formingAfterCrash(t,offset){
 const f=await lostWorker(t,'after',offset);
 const [old]=await f.rows();
 assert.equal(old.deadline_ms,null);
 // Fast-forward only this disposable room's lease, not wall time or
 // readiness. The earlier crash test still exercises the natural lease.
 await f.pool.query("UPDATE game.rooms SET lease_until=clock_timestamp()-interval '1 second' WHERE room_id=$1",[old.room_id]);
 const a=await f.worker(),b=await f.worker();
 const clients=[];
 for(let i=0;i<3;i++){
  const c=await f.connect(i%2?b:a,i);clients.push(c);c.join();
  await c.wait(m=>m.type==='waiting'&&m.preparing===true);
 }
 assert.equal(clients.some(c=>c.msgs.some(m=>m.type==='state')),false);
 return {...f,old,clients,a,b};
}
async function assertClosedAndRematch(f,t,start){
 const {old,clients,pool,a,b,connect,rows}=f;
 await Promise.all(clients.map(c=>c.wait(m=>m.type==='cancelled')));
 assert.equal(clients.some(c=>c.msgs.some(m=>m.type==='state')),false);
 const q=await pool.query(`SELECT r.status,r.deadline_ms,r.lease_owner,r.lease_until,r.revision::int,
  (SELECT count(*)::int FROM game.turn_receipts t WHERE t.room_id=r.room_id) AS receipts
  FROM game.rooms r WHERE r.room_id=$1`,[old.room_id]);
 assert.deepEqual(q.rows,[{status:'closed',deadline_ms:null,lease_owner:null,lease_until:null,revision:0,receipts:0}]);
 const notifyMs=Date.now()-start;
 // Reuse the exact existing sockets and both listeners after the end of
 // the first attempt. The fourth identity never saw the old board.
 await delay(110);
 const fourth=await connect(b,3);
 const players=[...clients,fourth];
 const t0=Date.now();
 for(const client of players)client.join();
 const states=await Promise.all(players.map(c=>c.wait(m=>m.type==='state',5500)));
 assert.equal(new Set(states.map(s=>s.roomId)).size,1);
 assert.notEqual(states[0].roomId,old.room_id);
 assert.equal(new Set(states.map(s=>s.seat)).size,4);
 assert.ok(states.every(s=>s.revision===0&&s.deadline===states[0].deadline));
 assert.deepEqual((await rows()).map(r=>r.room_id),[states[0].roomId]);
 const rematchMs=Date.now()-t0;
 // An old cancel (or a player trying to cancel after observing a state)
 // cannot close the new room once its deadline is present.
 await delay(110);
 players[1].send({type:'cancel'});
 await delay(420);
 assert.equal((await rows())[0].deadline_ms,String(states[0].deadline));
 players[states.findIndex(s=>s.seat===0)].send({type:'roll'});
 const rolls=await Promise.all(players.map(c=>c.wait(m=>m.event?.type==='roll')));
 assert.ok(rolls.every(r=>r.revision===1&&r.roomId===states[0].roomId));
 t.diagnostic('all 3 notified '+notifyMs+'ms, same-socket 4-seat rematch '+rematchMs+'ms; started room unaffected; one first roll');
}
test('forming room expires by DB age and frees three attached clients on two listeners', {timeout:18000},async t=>{
 const f=await formingAfterCrash(t,1080);
 // Seed an age beyond the 90s cutoff for this exact fixture. Workers
 // observe it through their normal polling path, no QA timer override.
 const start=Date.now();
 await f.pool.query("UPDATE game.rooms SET created_at=clock_timestamp()-interval '91 seconds' WHERE room_id=$1",[f.old.room_id]);
 await assertClosedAndRematch(f,t,start);
});
test('remote bound player cancels before start; a stale generation cannot cancel', {timeout:18000},async t=>{
 const f=await formingAfterCrash(t,1180);
 const {rollMailbox}=require('../../backend/railway/roll-mailbox.cjs');
 const {randomUUID}=require('node:crypto');
 const writer=new Pool({connectionString:process.env.LUCKY_QA_WORKER_URL});
 t.after(()=>writer.end());
 assert.equal(await rollMailbox(writer).cancelForming({roomId:f.old.room_id,uid:uid(1181),generation:randomUUID()}),false);
 assert.equal((await f.rows())[0].deadline_ms,null);
 await delay(110);
 const start=Date.now();
 f.clients[1].send({type:'cancel'});
 await assertClosedAndRematch(f,t,start);
});
test('a row lock before start cannot eat into Free4 first-turn time', {timeout:18000},async t=>{
 const f=await formingAfterCrash(t,1280);
 const {old,pool,connect,a,clients,rows}=f;
 const lock=await pool.connect();
 let held=false,afterRelease;
 try{
  await lock.query('BEGIN');held=true;
  await lock.query('SELECT room_id FROM game.rooms WHERE room_id=$1 FOR NO KEY UPDATE',[old.room_id]);
  const fourth=await connect(a,3);clients.push(fourth);fourth.join(old.room_id);
  const until=Date.now()+2500;
  let ready=0;
  while(Date.now()<until){
   ready=(await pool.query(`SELECT count(*)::int n FROM qa_roll_relay.connections WHERE room_id=$1
    AND ready_generation=generation AND ready_until>clock_timestamp()`,[old.room_id])).rows[0].n;
   if(ready===4)break;
   await delay(30);
  }
  assert.equal(ready,4,'all exact generations must be ready while the lock is held');
  await delay(1150);
  assert.equal((await rows())[0].deadline_ms,null);
  assert.equal(clients.some(c=>c.msgs.some(m=>m.type==='state')),false);
  afterRelease=Date.now();
  await lock.query('COMMIT');held=false;
 }finally{
  if(held)await lock.query('ROLLBACK').catch(()=>{});
  lock.release();
 }
 const first=await Promise.all(clients.map(c=>c.wait(m=>m.type==='state',4500)));
 assert.deepEqual(first.map(m=>m.roomId),Array(4).fill(old.room_id));
 assert.equal(new Set(first.map(m=>m.deadline)).size,1);
 const fromRelease=first[0].deadline-afterRelease;
 assert.ok(fromRelease>=19950,'deadline after lock release: '+fromRelease+'ms');
 assert.equal((await rows())[0].revision,0);
 t.diagnostic('four seats ready while DB lock held 1150ms; first deadline '+fromRelease+'ms after releasing it');
});

async function activeOwnerCrash(t,{offset,fast}){
 const {pool,worker,connect}=await fixture(t,{size:4,offset});
 const a=await worker(),b=await worker();
 const initial=await allJoin(connect,[a]);
 const room=initial.packets[0].roomId;
 const record=async()=> (await pool.query(`SELECT lease_owner,lease_epoch::int,lease_until,revision::int,deadline_ms
   FROM game.rooms WHERE room_id=$1`,[room])).rows[0];
 const revisions=async()=> (await pool.query(`SELECT revision::int,event_type,actor_index,lease_epoch::int
   FROM game.turn_receipts WHERE room_id=$1 ORDER BY revision`,[room])).rows;
 const identityAt=seat=>initial.packets.findIndex(m=>m.seat===seat);
 const remote=await Promise.all([1,2].map(async i=>{
  const identity=identityAt(i);
  const old=initial.sockets[identity].ws;
  const closed=once(old,'close');old.close();await within(closed,3000,'old socket remained open');
  const client=await connect(b,identity);client.join(room);
  assert.equal((await client.wait(m=>m.event?.type==='resume')).seat,i);
  return client;
 }));
 const actor0=initial.sockets[initial.packets.findIndex(m=>m.seat===0)];
 actor0.send({type:'roll'});
 await Promise.all(remote.map(c=>c.wait(m=>m.revision===1&&m.event?.type==='roll')));
 const before=await record();
 assert.equal(before.revision,1);
 await a.kill();
 const killed=Date.now();
 if(fast){
  // Local fixture: expire only the exact room's lease, keeping the current
  // deadline and revision unmodified so epoch-only relay refresh is tested.
  await pool.query("UPDATE game.rooms SET lease_until=clock_timestamp()-interval '1 second' WHERE room_id=$1",[room]);
 }
 const expiry=fast?killed:new Date(before.lease_until).getTime();
 const until=expiry+5500;
 let after;
 while(Date.now()<until){
  assert.ok(remote.every(c=>c.ws.readyState===WebSocket.OPEN),'surviving socket disconnected');
  after=await record();
  if(after.lease_epoch>before.lease_epoch)break;
  await delay(75);
 }
 const takeoverMs=Date.now()-expiry;
 assert.ok(after.lease_epoch===before.lease_epoch+1&&after.lease_owner!==before.lease_owner);
 if(!fast)assert.ok(Date.now()-killed>=25000);
 if(fast){
  assert.equal(after.revision,1);assert.equal(after.deadline_ms,before.deadline_ms);
  await delay(500); // two observer poll intervals for the internal epoch refresh
  assert.ok(remote.every(c=>c.msgs.filter(m=>m.type==='state'&&m.revision===1).length===1));
 }else{
  await Promise.all(remote.map(c=>c.wait(m=>m.roomId===room&&m.revision===2&&
   m.event?.type==='timeout',5000)));
 }
 const current=fast?1:2;
 remote[current-1].send({type:'roll'});
 const next=await Promise.all(remote.map(c=>c.wait(m=>m.roomId===room&&
  m.revision===current+1&&m.event?.type==='roll',5500)));
 assert.ok(next.every(m=>m.event.actor===current));
 assert.deepEqual(next.map(m=>m.seat),[1,2]);
 assert.deepEqual(await revisions(),[
  {revision:1,event_type:'roll',actor_index:0,lease_epoch:before.lease_epoch},
  ...(!fast?[{revision:2,event_type:'timeout',actor_index:1,lease_epoch:after.lease_epoch}]:[]),
  {revision:current+1,event_type:'roll',actor_index:current,lease_epoch:after.lease_epoch}
 ]);
 const count=(await pool.query(`SELECT count(*)::int n FROM game.rooms WHERE status='playing'
  AND seats @> jsonb_build_array(jsonb_build_object('uid',$1::text))`,[uid(offset)])).rows[0].n;
 assert.equal(count,1);
 assert.ok(remote.every(c=>c.ws.readyState===WebSocket.OPEN));
 // A later ordinary resume on the new owner replaces an observer only once
 // the new connection generation is ready, never on an unrelated identity.
 const oldClosed=once(remote[0].ws,'close');
 const replacement=await connect(b,identityAt(1));replacement.join(room);
 assert.equal((await replacement.wait(m=>m.event?.type==='resume')).seat,1);
 assert.equal((await within(oldClosed,3000,'duplicate observer did not retire'))[0],4000);
 assert.equal(remote[1].ws.readyState,WebSocket.OPEN);
 t.diagnostic('new lease after '+takeoverMs+'ms from expiry, two original sockets rolled without rejoin; '+(fast?'same revision fence refresh':'natural lease expiry and one timeout'));
}
test('same-socket takeover refreshes an epoch at the same revision without a duplicate event',
 {timeout:18000},t=>activeOwnerCrash(t,{offset:1380,fast:true}));
test('same-socket takeover after a natural owner lease expiry preserves two live observers',
 {timeout:54000},t=>activeOwnerCrash(t,{offset:1480,fast:false}));

test('forming feed boost is temporary; failed optional reads do not disconnect a waiting seat',
 {timeout:19000},async t=>{
 const f=await lostWorker(t,'after',1580);
 const [old]=await f.rows();
 await f.pool.query("UPDATE game.rooms SET lease_until=clock_timestamp()-interval '1 second' WHERE room_id=$1",[old.room_id]);
 const a=await f.worker(),b=await f.worker();
 const first=await f.connect(a,0);first.join();
 await first.wait(m=>m.type==='waiting'&&m.preparing);
 // Four consecutive failures on the ordinary poll would normally close a
 // socket. Optional queries cannot spend that failure budget.
 await b.command('qa-fail-extra-feed',{count:5});
 const second=await f.connect(b,1);second.join();
 await second.wait(m=>m.type==='waiting'&&m.preparing);
 await delay(650);
 const counts=await b.command('qa-feed-counts');
 assert.ok(counts.formingExtra>=4&&counts.formingExtra<=10,JSON.stringify(counts));
 assert.equal(second.ws.readyState,WebSocket.OPEN);
 assert.equal((await f.rows())[0].deadline_ms,null);
 await delay(800);
 const quiet=await b.command('qa-feed-counts');
 assert.equal(quiet.formingExtra,counts.formingExtra);
 assert.ok(quiet.regular>counts.regular);
 const third=await f.connect(a,2),fourth=await f.connect(b,3);
 third.join();fourth.join();
 const packets=await Promise.all([first,second,third,fourth].map(c=>c.wait(m=>m.type==='state')));
 assert.ok(packets.every(m=>m.roomId===old.room_id&&m.revision===0));
 assert.equal(new Set(packets.map(m=>m.deadline)).size,1);
 t.diagnostic('optional probes '+counts.formingExtra+' during boost; unchanged after 800ms; waiting socket stayed open and joined the same room');
});

test('explicit queue cancel commits after allocation before bind, then all four can requeue',
 {timeout:19000},async t=>{
 const offset=1680;
 const {pool,connect,worker}=await fixture(t,{size:4,offset});
 const a=await worker(),b=await worker();
 await b.command('qa-hold-binding');
 const paused=b.event('qa-binding-held');
 void paused.catch(()=>{});
 const players=[];
 for(let i=0;i<4;i++){
  const c=await connect(i===1?b:a,i);players.push(c);c.join();
  await c.wait(m=>m.type==='waiting');
 }
 await paused;
 const readRooms=async()=> (await pool.query(`SELECT room_id,status,revision::int,deadline_ms,lease_owner
  FROM game.rooms WHERE seats @> jsonb_build_array(jsonb_build_object('uid',$1::text))
  ORDER BY created_at`,[uid(offset)])).rows;
 const [old]=await readRooms();
 assert.equal(old.status,'playing');assert.equal(old.deadline_ms,null);
 assert.equal((await pool.query('SELECT count(*)::int n FROM qa_roll_relay.connections WHERE room_id=$1 AND uid=$2',
  [old.room_id,uid(offset+1)])).rows[0].n,0);
 await delay(120);
 const begun=Date.now();
 players[1].send({type:'cancel'});
 await players[1].wait(m=>m.type==='cancelled',1700);
 const resultMs=Date.now()-begun;
 await b.command('qa-release-binding');
 await Promise.all(players.map(c=>c.wait(m=>m.type==='cancelled',4000)));
 assert.ok(players.every(c=>!c.msgs.some(m=>m.type==='state')));
 const [closed]=await readRooms();
 assert.deepEqual(closed,{room_id:old.room_id,status:'closed',revision:0,deadline_ms:null,lease_owner:null});
 assert.equal((await pool.query('SELECT count(*)::int n FROM game.turn_receipts WHERE room_id=$1',[old.room_id])).rows[0].n,0);
 await delay(140);
 for(const c of players)c.join();
 const restarted=await Promise.all(players.map(c=>c.wait(m=>m.type==='state',5500)));
 assert.notEqual(restarted[0].roomId,old.room_id);
 assert.ok(restarted.every(m=>m.roomId===restarted[0].roomId));
 assert.equal(new Set(restarted.map(m=>m.seat)).size,4);
 assert.deepEqual((await readRooms()).map(r=>r.status),['closed','playing']);
 t.diagnostic('explicit cancel acknowledged in '+resultMs+'ms while bind held; zero receipts; exactly one replacement room');
});

test('old queue generation cannot replace resumed binding or cancel a started room',
 {timeout:19000},async t=>{
 const offset=1780;
 const f=await formingAfterCrash(t,offset);
 const {pool,old,clients,a,b,connect}=f;
 const {allocator}=require('../../backend/railway/shared-free-queue.cjs');
 const {rollMailbox}=require('../../backend/railway/roll-mailbox.cjs');
 const {randomUUID}=require('node:crypto');
 const writer=new Pool({connectionString:process.env.LUCKY_QA_WORKER_URL});
 t.after(()=>writer.end());
 const queue=allocator(writer,randomUUID()),mail=rollMailbox(writer);
 const exact=async n=>(await pool.query(`SELECT a.generation AS queued,b.generation AS bound
  FROM qa_durable_match.seats a JOIN qa_roll_relay.connections b USING(room_id,uid)
  WHERE a.room_id=$1 AND a.uid=$2`,[old.room_id,uid(offset+n)])).rows[0];
 const {queued,bound}=await exact(1);
 assert.notEqual(queued,bound);
 assert.equal(await mail.bind(old.room_id,uid(offset+1),queued,{queued:true}),false);
 assert.equal(await queue.cancelIntent(uid(offset+1),queued),false);
 assert.deepEqual(await exact(1),{queued,bound});
 assert.equal((await f.rows())[0].deadline_ms,null);
 const fourth=await connect(b,3);fourth.join(old.room_id);
 const started=await Promise.all([...clients,fourth].map(c=>c.wait(m=>m.type==='state')));
 const deadline=started[0].deadline;
 assert.ok(deadline>0);
 assert.equal(await queue.cancelIntent(uid(offset+1),queued),false);
 assert.equal((await f.rows())[0].deadline_ms,String(deadline));
 assert.ok([...clients,fourth].every(c=>!c.msgs.some(m=>m.type==='cancelled')));
});
