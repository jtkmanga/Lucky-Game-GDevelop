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
  return {port,pid:child.pid,log:()=>log,dead:()=>within(end,9000,'child did not stop after allocation'),stop:async()=>{child.kill('SIGTERM');await within(end,4000,'worker did not stop');}};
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
