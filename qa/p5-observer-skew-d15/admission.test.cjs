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
async function fixture(t,{size=5,offset=0,loseAck=false}={}){
 const tickets=Array.from({length:size},()=>randomBytes(32).toString('hex'));
 const pool=new Pool({connectionString:db.toString()});
 t.after(()=>pool.end());
 await pool.query('INSERT INTO auth.users SELECT unnest($1::uuid[])',[tickets.map((_,i)=>uid(offset+i))]);
 const root=path.resolve(__dirname,'../..');
 async function worker(){
  const child=fork(path.join(root,'railway-runtime/backend/railway/secure-server.cjs'),[],{
   execArgv:['--require',path.join(__dirname,'admission-preload.cjs')],
   env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,PORT:'0',DATABASE_URL:process.env.LUCKY_QA_WORKER_URL,LUCKY_QA_WORKER_URL:process.env.LUCKY_QA_WORKER_URL,
    LUCKY_QA_LOSE_ALLOC_ACK:loseAck?'1':'0',LUCKY_QA_TICKETS:JSON.stringify(Object.fromEntries(tickets.map((ticket,i)=>[ticket,uid(offset+i)])))},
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


test('fresh shared queue does not consume the 65th remote seat until its listener can deliver', {timeout:38000}, async t=>{
 const {a,b,pool,connect}=await fixture(t,{size:68,offset:800});
 const groups=[];
 for(let g=0;g<16;g++){
  const sockets=[];
  for(let i=0;i<4;i++){
   const c=await connect(a,g*4+i);sockets.push(c);c.join();if(i<3)await c.wait(x=>x.type==='waiting');
  }
  const started=await Promise.all(sockets.map(c=>c.wait(x=>x.event?.type==='start')));
  groups.push({room:started[0].roomId,sockets});
 }
 for(let g=0;g<16;g++){
  const q=groups[g];
  for(let i=0;i<4;i++){
   const quitting=once(q.sockets[i].ws,'close');q.sockets[i].ws.close();
   await within(quitting,2000,'observer old socket close missing');
   const rem=await connect(b,g*4+i);q.sockets[i]=rem;rem.join(q.room);
   const s=await rem.wait(x=>x.event?.type==='resume');assert.equal(s.seat,i);
  }
 }
 // 64 occupied remote slots on B, but three more eligible users on A.
 const next=[];
 for(let n=64;n<68;n++){
  const c=await connect(n===67?b:a,n);next.push(c);c.join();
  await c.wait(x=>x.type==='waiting');
 }
 const snapshot=async()=> (await pool.query(`SELECT
   (SELECT count(*)::int FROM game.rooms) rooms,
   (SELECT count(*)::int FROM qa_durable_match.waiting) waiting`)).rows[0];
 await delay(450);
 assert.deepEqual(await snapshot(),{rooms:16,waiting:3});
 assert.equal(next.some(c=>c.msgs.some(x=>x.type==='state')),false);
 next[3].send({type:'cancel'});await next[3].wait(x=>x.type==='cancelled');
 assert.deepEqual(await snapshot(),{rooms:16,waiting:3});
 const again=await connect(b,67);next[3]=again;again.join();await again.wait(x=>x.type==='waiting');
 await delay(130);
 assert.deepEqual(await snapshot(),{rooms:16,waiting:3});
 const release=Date.now(),closed=once(groups[0].sockets[0].ws,'close');
 groups[0].sockets[0].ws.close();await within(closed,2000,'observer slot not released');
 const packets=await Promise.all(next.map(c=>c.wait(m=>m.event?.type==='start',5000)
  .catch(e=>{throw Error(e.message+' | '+a.log()+' | '+b.log());})));
 const room=packets[0].roomId,elapsed=Date.now()-release;
 assert.deepEqual(packets.map(p=>[p.roomId,p.seat,p.revision]),[0,1,2,3].map(i=>[room,i,0]));
 assert.ok(packets.every(p=>p.deadline===packets[0].deadline));
 assert.ok(packets[0].deadline>=release+19000&&packets[0].deadline<=release+23500);
 assert.deepEqual(await snapshot(),{rooms:17,waiting:0});
 assert.equal((await pool.query('SELECT count(*)::int n FROM game.turn_receipts WHERE room_id=$1',[room])).rows[0].n,0);
 t.diagnostic('64 active observers; fresh 65th blocked without room or timer, cancelled/rejoined, all four delivered '+elapsed+'ms after release');
});
