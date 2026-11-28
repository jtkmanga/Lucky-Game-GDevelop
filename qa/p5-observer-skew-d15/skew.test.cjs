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

test('one listener at the 64-observer limit defers the next seat and recovers it after one leaves', {timeout:45000},async t=>{
 const {a,b,pool,connect}=await fixture(t,{size:68,offset:700});
 const groups=[];
 for(let n=0;n<17;n++){
  const sockets=[];
  for(let i=0;i<4;i++){const c=await connect(a,n*4+i);sockets.push(c);c.join();if(i<3)await c.wait(m=>m.type==='waiting');}
  const started=await Promise.all(sockets.map(s=>s.wait(m=>m.event?.type==='start')));
  groups.push({room:started[0].roomId,sockets});
 }
 // Move all four seats of each of the first 16 A-owned rooms. The
 // transport stays connected, so the application must retain 64 observers.
 for(let n=0;n<16;n++){
  const q=groups[n];
  for(let i=0;i<4;i++){
   const done=once(q.sockets[i].ws,'close');q.sockets[i].ws.close();await within(done,2000,'disconnect missing');
   const c=await connect(b,n*4+i);q.sockets[i]=c;c.join(q.room);
   const r=await c.wait(m=>m.event?.type==='resume');
   assert.deepEqual([r.roomId,r.seat],[q.room,i]);
  }
 }
 const target=groups[16],done=once(target.sockets[0].ws,'close');target.sockets[0].ws.close();
 await within(done,2000,'disconnect missing');
 const c=await connect(b,64);
 const start=Date.now();c.join(target.room);
 const deferred=await c.wait(m=>m.type==='resume_wait');
 assert.equal(deferred.roomId,target.room);
 assert.equal(c.msgs.some(m=>m.type==='state'),false);
 const stopped=once(groups[0].sockets[0].ws,'close');
 groups[0].sockets[0].ws.close();await within(stopped,2000,'release one observer');
 await delay(200);c.join(target.room);
 const r=await c.wait(m=>m.event?.type==='resume');
 assert.deepEqual([r.roomId,r.seat],[target.room,0]);
 const q=await pool.query('SELECT count(*)::int AS n FROM game.rooms WHERE room_id=$1',[target.room]);
 assert.equal(q.rows[0].n,1);
 t.diagnostic('64 remote observers held on one listener; 65th resume deferred, then same room/seat recovered '+(Date.now()-start)+'ms after first attempt once a slot was freed; shared-queue admission not covered');
});
