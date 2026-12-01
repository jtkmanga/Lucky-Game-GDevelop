'use strict';
const assert=require('node:assert/strict'),{once}=require('node:events');
const {setTimeout:sleep}=require('node:timers/promises'),{performance}=require('node:perf_hooks');
const {WebSocket}=require('ws'),{isDeepStrictEqual}=require('node:util');
async function run(m,auth,fixture){
 const keys=['a','b','c','d','e'],urls=keys.map(k=>m.urls[k]);
 const loop=urls.every(url=>/^ws:\/\/127\.0\.0\.1:[0-9]+\/ws$/.test(url));
 if(!m.roster||m.roster.length!==1000||new Set(urls).size!==5||fixture!==undefined&&!loop)
  throw Error('PILOT_RUNNER_SCOPE_REFUSED');
 const duration=fixture?.durationMs??120000;
 if(!Number.isSafeInteger(duration)||duration<10000||duration>120000||duration%5000)
  throw Error('PILOT_RUNNER_DURATION_REFUSED');
 const steadyCadence=5000,clients=[],errors=[],rewards=[],rollLatency=[],joinLatency=[];
 const wide={bytes:0,frames:0,proofFrames:0,proofBytes:0};
 let closing=false;
 const wall=()=>Math.round(performance.now());
 const cell={urls,auth,roster:m.roster,peers:[],rooms:[]};
async function until(fn,ms,message){
 const end=performance.now()+ms;
 while(performance.now()<end){
  if(errors.length)throw Error(errors[0]);
  const v=await fn();if(v)return v;
  await sleep(5);
 }
 throw Error(message);
}
async function timeout(p,ms,message){
 const ac=new AbortController();
 try{return await Promise.race([p,sleep(ms,null,{signal:ac.signal}).then(()=>{throw Error(message);})]);}
 finally{ac.abort();}
}
async function join(cell,i){
 const side='abcde'[i%5],uid=cell.roster[i],url=cell.urls[i%5],socket=new WebSocket(url,
  {headers:{'x-lucky-qa-admission':cell.auth.header(side)},followRedirects:false,handshakeTimeout:4000,maxPayload:131072});
 const p={socket,side,uid,name:'QA '+i,head:null,joinAt:null,proofUntil:0,rematchFrom:null};clients.push(p);cell.peers.push(p);
 socket.on('error',()=>{if(!closing)errors.push('socket error');});
 socket.on('close',()=>{if(!closing)errors.push('unexpected socket close');});
 socket.on('message',raw=>{
  try{
   const frame=JSON.parse(raw.toString());
   wide.frames++;wide.bytes+=raw.length;
   if(frame.type==='roll_ready'){
    wide.proofFrames++;wide.proofBytes+=raw.length;
    if(p.head?.roomId===frame.roomId&&p.head.revision===frame.revision)p.proofUntil=wall()+frame.rollReadyMs;return;
   }
   if(frame.type==='error')throw Error(frame.message);
   if(frame.type!=='state')return;
   if(!p.head&&!p.rematchFrom)joinLatency.push(wall()-p.joinAt);
   if(p.rematchFrom&&frame.roomId===p.rematchFrom)return;
   if(p.head&&(p.head.roomId!==frame.roomId||frame.revision<=p.head.revision))throw Error('room or revision divergence');
   p.head={...frame,at:wall()};p.proofUntil=wall()+(frame.rollReadyMs??0);
  }catch(e){if(!closing)errors.push(String(e.message));}
 });
 await timeout(once(socket,'open'),4500,'WebSocket not open');
 p.joinAt=wall();
 socket.send(JSON.stringify({type:'join',mode:'free',name:'QA '+i,accessToken:cell.auth.issue(uid,side)}));
}
async function fill(cell,from,to){
 for(let i=from;i<to;i+=20){
  await until(()=>cell.peers.filter(p=>!p.head).length<=100,10000,'Backpressure: over 100 pending joins');
  await Promise.all(Array.from({length:Math.min(20,to-i)},(_,j)=>join(cell,i+j)));
  await sleep(42);
 }
 await until(()=>cell.peers.length===to&&cell.peers.every(p=>p.head),12500,to+' seats not ready; first state '+cell.peers.filter(p=>p.head).length);
 const groups=new Map();
 for(const p of cell.peers){
  const s=p.head,room=groups.get(s.roomId)??Array(4).fill(null);
  assert.equal(room[s.seat],null);room[s.seat]=p;groups.set(s.roomId,room);
 }
 cell.rooms=[...groups.values()];
 assert.equal(cell.rooms.length,to/4);
 assert.ok(cell.rooms.every(p=>p.every(Boolean)));
}
function syncRoom(group){
 const h=group[0].head;
 if(!h||!group.every(p=>p.head?.roomId===h.roomId&&p.head.revision===h.revision))return null;
 return h;
}
async function issueRoll(group,initial){
 const actor=group[initial.game.current],at=wall();
 actor.socket.send('{"type":"roll"}');
 await until(()=>group.every(p=>p.head.revision>initial.revision),2800,'roll not delivered to four seats');
 const first=group[0].head;
 assert.ok(group.every(p=>p.head.roomId===first.roomId&&p.head.revision===initial.revision+1&&p.head.event.type==='roll'&&
  p.head.event.actor===initial.game.current&&p.head.deadline===first.deadline&&isDeepStrictEqual(p.head.game,first.game)));
 rollLatency.push(Math.max(...group.map(p=>p.head.at))-at);
 if(first.game.over)rewards.push(first.roomId);
 return first;
}
let rematchChain=Promise.resolve(),rematches=0;
async function rematch(cell,group,prior){
 // At most one four-seat rematch in the shared queue at a time.
 const job=rematchChain.then(async()=>{
  await sleep(180);
  for(const p of group){
   p.head=null;p.rematchFrom=prior;
   p.socket.send(JSON.stringify({type:'join',mode:'free',name:p.name,accessToken:cell.auth.issue(p.uid,p.side)}));
  }
  await until(()=>group.every(p=>p.head),5500,'rematch did not bring back four seats');
  assert.ok(group.every(p=>p.head.event.type==='start'&&p.head.roomId!==prior&&p.head.revision===0));
  const sorted=group.toSorted((a,b)=>a.head.seat-b.head.seat);
  assert.deepEqual(sorted.map(p=>p.head.seat),[0,1,2,3]);
  assert.ok(syncRoom(sorted));
  for(const p of sorted)p.rematchFrom=null;
  group.splice(0,4,...sorted);rematches++;
 });
 rematchChain=job.catch(()=>{});
 return job;
}

 try{
  if(m.intake-Date.now()<duration+45000)throw Error('PILOT_WINDOW_TOO_SHORT');
  let prior=0;
  for(const n of [100,300,600,1000]){
   await fill(cell,prior,n);prior=n;
   if(errors.length||clients.filter(p=>p.socket.readyState===WebSocket.OPEN).length!==n)throw Error('PILOT_RAMP_FAILED');
   if(!loop)console.log('PILOT_RAMP '+JSON.stringify({sockets:n,rooms:n/4}));
  }
  if(m.intake-Date.now()<duration+5000)throw Error('PILOT_WINDOW_TOO_SHORT');
  const start=performance.now(),end=start+duration,ws0=wide.bytes,active=new Set();
  let minSockets=1000,completed=0,late=0,skipped=0,sent=0;
  const ticks=duration/steadyCadence;
  const check=setInterval(()=>{
   minSockets=Math.min(minSockets,clients.filter(p=>p.socket.readyState===WebSocket.OPEN).length);
  },200);
  const edge=[],busy=new Set();
  try{
   for(let tick=0;tick<ticks;tick++){
    const base=start+tick*steadyCadence;
    await sleep(Math.max(0,base-performance.now()));
    if(errors.length)throw Error('PILOT_SOCKET_OR_TURN_FAILED');
    for(const [i,g] of cell.rooms.entries()){
     const job=(async()=>{
      const due=base+i*(steadyCadence-50)/cell.rooms.length;
      await sleep(Math.max(0,due-performance.now()));
      if(errors.length||Date.now()>=m.intake)return;
      if(performance.now()>=end||performance.now()-due>500||busy.has(g)){skipped++;return;}
      const p=syncRoom(g);
      if(!p||p.game.over||p.deadline-Date.now()<1600||g[p.game.current].proofUntil<=wall()){skipped++;return;}
      busy.add(g);sent++;
      try{
       const next=await issueRoll(g,p);
       if(performance.now()<end){completed++;edge.push(rollLatency.at(-1));}else late++;
       if(next.game.over&&performance.now()<end)await rematch(cell,g,next.roomId);
      }catch{errors.push('PILOT_ACTION_FAILED');}finally{busy.delete(g);}
     })();
     active.add(job);job.finally(()=>active.delete(job));
    }
   }
   await sleep(Math.max(0,end-performance.now()));
   const wsActive=wide.bytes-ws0;
   await timeout(Promise.allSettled([...active]),5000,'PILOT_DRAIN_DEADLINE');
   const opportunities=ticks*250;
   const sorted=edge.toSorted((a,b)=>a-b),p95=sorted[Math.ceil(sorted.length*.95)-1],p99=sorted[Math.ceil(sorted.length*.99)-1];
   if(errors.length||completed/opportunities<.98||minSockets!==1000||p95>1000||p99>2000||completed+late!==sent)
    throw Error('PILOT_ACCEPTANCE_FAILED');
   return {duration,opportunities,sent,completed,late,skipped,p95,p99,minSockets,wsActive,rematches,finishes:rewards.length};
  }finally{clearInterval(check);}
 }finally{
  closing=true;clients.forEach(p=>p.socket.terminate());
 }
}
module.exports={run};
