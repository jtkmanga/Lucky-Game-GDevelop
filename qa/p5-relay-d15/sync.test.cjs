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
 async function worker(){
  const child=fork(path.join(root,'railway-runtime/backend/railway/secure-server.cjs'),[],{
   execArgv:['--require',path.join(__dirname,'preload.cjs')],
   env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,PORT:'0',DATABASE_URL:process.env.LUCKY_QA_WORKER_URL,LUCKY_QA_WORKER_URL:process.env.LUCKY_QA_WORKER_URL,
    LUCKY_QA_TICKETS:JSON.stringify(Object.fromEntries(tickets.map((ticket,i)=>[ticket,uid(offset+i)])))},
   stdio:['ignore','pipe','pipe','ipc']
  });
  const end=once(child,'exit');let log='';
  for(const stream of [child.stderr,child.stdout])stream.on('data',x=>{log=(log+x).slice(-3000);});
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await within(end,3500,'shutdown timeout').catch(()=>child.kill('SIGKILL'));}await end;});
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
 return {a,b,pool,connect,worker};
}

test('all four seats roll once across two packaged workers; duplicate, out-of-turn and old socket do not add receipts', {timeout:20000},async t=>{
 const {a,b,pool,connect,worker}=await fixture(t);
 const sockets=[];
 for(let i=0;i<4;i++){
  const c=await connect(a,i);sockets.push(c);c.join();
  if(i<3)await c.wait(m=>m.type==='waiting');
 }
 const start=await Promise.all(sockets.map(c=>c.wait(m=>m.event?.type==='start')));
 const room=start[0].roomId;
 for(const i of [2,3]){
  const close=once(sockets[i].ws,'close');sockets[i].ws.close();await within(close,2000,'close missing');
  sockets[i]=await connect(b,i);sockets[i].join(room);
  const resumed=await sockets[i].wait(m=>m.event?.type==='resume');assert.equal(resumed.seat,i);assert.equal(resumed.roomId,room);
 }
 // Rejoin seat 2 twice on its non-owner. Before replacing it, capture the
 // server-assigned generation in the disposable database, not client input.
 const old=sockets[2], closed=once(old.ws,'close');
 const getGeneration=async()=> (await pool.query('SELECT generation FROM qa_roll_relay.connections WHERE room_id=$1 AND uid=$2',[room,uid(2)])).rows[0]?.generation;
 const oldGeneration=await getGeneration();
 sockets[2]=await connect(b,2);sockets[2].join(room);
 await sockets[2].wait(m=>m.event?.type==='resume');assert.deepEqual(await within(closed,2000,'old socket not closed'),[4000,Buffer.from('duplicate session')]);
 assert.notEqual(await getGeneration(),oldGeneration);
 await delay(140);
 sockets[3].send({type:'roll'});
 await sockets[3].wait(m=>m.type==='error');
 assert.equal((await pool.query('SELECT 1 FROM game.turn_receipts WHERE room_id=$1',[room])).rowCount,0);
 for(let actor=0;actor<4;actor++){
  if(actor===2){
   // A stale durable request can remain after reconnect. Seed one directly
   // as a QA fixture. It must not run or prevent the new generation's roll.
   await pool.query(`INSERT INTO qa_roll_relay.commands(room_id,uid,generation,owner_id,lease_epoch,revision)
      SELECT room_id,$2,$3,lease_owner,lease_epoch,revision FROM game.rooms WHERE room_id=$1`,[room,uid(2),oldGeneration]);
   await delay(200);
   assert.equal((await pool.query('SELECT revision FROM game.rooms WHERE room_id=$1',[room])).rows[0].revision,'2');
  }
  sockets[actor].send({type:'roll'});
  if(actor===2)sockets[actor].send({type:'roll'});
  const rolls=await Promise.all(sockets.map(c=>c.wait(m=>m.event?.type==='roll'&&m.revision===actor+1,4000)
   .catch(e=>{throw Error(e.message+' | '+a.log()+' | '+b.log());})));
  rolls.forEach((m,i)=>{
   assert.equal(m.roomId,room);assert.equal(m.seat,i);assert.deepEqual(m.game,rolls[0].game);
   assert.deepEqual(m.event,rolls[0].event);assert.equal(m.event.actor,actor);
  });
  assert.ok(rolls[0].event.dice>=1&&rolls[0].event.dice<=6);
 }
 const receipts=await pool.query("SELECT revision,lease_epoch,event_type,actor_index FROM game.turn_receipts WHERE room_id=$1 ORDER BY revision",[room]);
 assert.deepEqual(receipts.rows,Array.from({length:4},(_,i)=>({revision:String(i+1),lease_epoch:'1',event_type:'roll',actor_index:i})));
 for(const c of sockets){
  assert.deepEqual(c.msgs.filter(m=>m.event?.type==='roll').map(m=>m.revision),[1,2,3,4]);
 }
 // Old owner actually exits; shorten only its remaining lease in this
 // local fixture. B resumes and claims the existing durable room.
 await a.stop();
 await pool.query("UPDATE game.rooms SET lease_until=clock_timestamp()-interval '1 second' WHERE room_id=$1",[room]);
 for(const i of [2,3]){
  const closing=once(sockets[i].ws,'close');sockets[i].ws.close();await within(closing,2000,'observer did not close');
  sockets[i]=await connect(b,i);sockets[i].join(room);
  const resumed=await sockets[i].wait(m=>m.event?.type==='resume');assert.equal(resumed.revision,4);assert.equal(resumed.seat,i);
 }
 const c=await worker();
 for(const i of [0,1]){
  sockets[i]=await connect(c,i);sockets[i].join(room);
  const resumed=await sockets[i].wait(m=>m.event?.type==='resume');assert.equal(resumed.revision,4);assert.equal(resumed.seat,i);
 }
 await delay(145);
 sockets[0].send({type:'roll'});
 const fifth=await Promise.all(sockets.map(socket=>socket.wait(m=>m.event?.type==='roll'&&m.revision===5,4000)));
 fifth.forEach((m,i)=>{assert.equal(m.roomId,room);assert.equal(m.seat,i);assert.deepEqual(m.game,fifth[0].game);});
 const tail=await pool.query('SELECT revision,lease_epoch,event_type,actor_index FROM game.turn_receipts WHERE room_id=$1 AND revision>4',[room]);
 assert.deepEqual(tail.rows,[{revision:'5',lease_epoch:'2',event_type:'roll',actor_index:0}]);
});

test('100 simultaneous synthetic WebSocket clients play all four seats per room across two local listeners', {timeout:35000},async t=>{
 const {a,b,pool,connect}=await fixture(t,{size:100,offset:100});
 const groups=[];
 let peak=0;const started=performance.now();
 for(let g=0;g<25;g++){
  const own=g%2?a:b,other=g%2?b:a, sockets=[];
  for(let seat=0;seat<4;seat++){
   const c=await connect(own,4*g+seat);sockets.push(c);c.join();
   if(seat<3)await c.wait(m=>m.type==='waiting');
  }
  const room=(await sockets[0].wait(m=>m.event?.type==='start')).roomId;
  groups.push({own,other,sockets,room});
 }
 assert.equal(new Set(groups.map(g=>g.room)).size,25);
 const countOpen=()=>groups.flatMap(g=>g.sockets).filter(c=>c.ws.readyState===WebSocket.OPEN).length;
 peak=countOpen();assert.equal(peak,100);
 await Promise.all(groups.map(async({other,sockets,room},g)=>{
  for(const seat of [2,3]){
   const old=sockets[seat].ws,closed=once(old,'close');old.close();await within(closed,2000,'close missing');
   const remote=await connect(other,4*g+seat);remote.join(room);sockets[seat]=remote;
   const resumed=await remote.wait(m=>m.event?.type==='resume',5000);
   assert.equal(resumed.roomId,room);assert.equal(resumed.seat,seat);
  }
 }));
 assert.equal(countOpen(),100);
 await delay(150); // respect the real server's per-socket message interval
 for(let actor=0;actor<4;actor++){
  for(const g of groups)g.sockets[actor].send({type:'roll'});
  await Promise.all(groups.map(async({room,sockets})=>{
   const result=await Promise.all(sockets.map(c=>c.wait(m=>m.event?.type==='roll'&&m.revision===actor+1,7000)
    .catch(e=>{throw Error(e.message+' | '+a.log()+' | '+b.log());})));
   result.forEach((p,seat)=>{
    assert.equal(p.roomId,room);assert.equal(p.seat,seat);assert.equal(p.event.actor,actor);
    assert.deepEqual(p.event,result[0].event);assert.deepEqual(p.game,result[0].game);
   });
  }));
  assert.equal(countOpen(),100);
 }
 const stored=await pool.query(`SELECT revision::int,actor_index,count(*)::int AS n FROM game.turn_receipts
  WHERE room_id=ANY($1::uuid[]) GROUP BY revision,actor_index ORDER BY revision`,[groups.map(g=>g.room)]);
 assert.deepEqual(stored.rows,Array.from({length:4},(_,i)=>({revision:i+1,actor_index:i,n:25})));
 const remoteRows=await pool.query('SELECT count(*)::int AS n FROM qa_roll_relay.commands WHERE room_id=ANY($1::uuid[])',
  [groups.map(g=>g.room)]);
 assert.equal(remoteRows.rows[0].n,0);
 t.diagnostic('100 simultaneous loopback connections / 25 rooms / 100 committed rolls, including 50 from non-owner listeners; '+Math.round(performance.now()-started)+'ms total scenario, not hosted capacity');
});
