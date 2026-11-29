'use strict';
const {isDeepStrictEqual}=require('node:util'),{performance}=require('node:perf_hooks');
const {once,setMaxListeners}=require('node:events'),{WebSocket}=require('ws');
const {setTimeout:sleep}=require('node:timers/promises');
const {coverage}=require('./soak-coverage.cjs'),{createReport}=require('./soak-windows.cjs');
const hour=3600000,interval=5000;
const uidPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
let used=false;
async function runSoak(m,auth,fixture){
 const loopback=m.urls?.length===2&&m.urls.every(url=>/^ws:\/\/127\.0\.0\.1:\d+\/ws$/.test(url));
 if(used||m.roster?.length!==100||new Set(m.roster).size!==100||m.urls?.length!==2||m.urls[0]===m.urls[1]||
    !Number.isSafeInteger(m.intake)||(!loopback&&fixture!==undefined))throw Error('soak runner scope');
 const duration=fixture?.duration??hour,cadence=fixture?.cadence??interval;
 if(!Number.isSafeInteger(duration)||!Number.isSafeInteger(cadence)||duration<5000||duration>hour||cadence<150||
    m.intake-Date.now()<duration+20000)throw Error('soak runner window too short');
 used=true;
 const control=new AbortController(),signal=control.signal;setMaxListeners(130,signal);
 const clients=[],report=createReport(),traffic=coverage();
 const boot=performance.now();
 let activeAt,cutoff,heartbeat,hard,activeRooms=0,finishes=0,rematches=0,rematchChain=Promise.resolve(), ending=false;
 const elapsed=()=>performance.now()-activeAt;
 const withinWindow=()=>!ending&&!signal.aborted&&elapsed()<duration;
 function fail(code){if(!signal.aborted)control.abort(Error(code));}
 function delay(ms){return sleep(ms,undefined,{signal});}
 function sample(){
  if(!withinWindow())return;
  const n=clients.filter(c=>c.ws.readyState===WebSocket.OPEN).length;
  traffic.observe({atMs:elapsed(),openSockets:n,activeRooms});
  if(n!==100)fail('SOAK_CONNECTIVITY_LOSS');
 }
 function frame(c,p){
  if(!p||typeof p.type!=='string'||p.type==='error')return fail('SOAK_SERVER_REFUSED');
  if(p.type!=='state')return;
  if(c.inbox.length>=5)return fail('SOAK_INBOX_OVERFLOW');
  c.inbox.push(p);
 }
 async function open(uid,i){
  const side=i%2?'b':'a',headers={'x-lucky-qa-admission':auth.header(side)};
  const ws=new WebSocket(m.urls[i%2],{headers,followRedirects:false,handshakeTimeout:5000,maxPayload:131072});
  const c={ws,uid,side,inbox:[],name:'QA player '+(i+1)};clients.push(c);
  ws.on('close',()=>{if(!ending)fail('SOAK_SOCKET_CLOSED');});
  ws.on('error',()=>{if(!ending)fail('SOAK_SOCKET_ERROR');});
  ws.on('message',raw=>{try{frame(c,JSON.parse(raw.toString()));}catch{fail('SOAK_BAD_FRAME');}});
  await once(ws,'open',{signal});return c;
 }
 async function take(c,want){
  const until=performance.now()+9500;
  while(performance.now()<until){
   signal.throwIfAborted();
   if(c.inbox.length){
    const p=c.inbox.shift();
    if(!want(p))throw Error('SOAK_UNEXPECTED_STATE');
    return p;
   }
   await delay(10);
  }
  throw Error('SOAK_STATE_TIMEOUT');
 }
 function check(game,p,mode){
  if(!uidPattern.test(p?.roomId??'')||!Number.isInteger(p.seat)||p.seat<0||p.seat>3||
     p.game?.mode!=='free'||p.game.players?.length!==4||!p.game.board||
     !isDeepStrictEqual(p.game,game)||(mode==='live'?!Number.isSafeInteger(p.deadline):p.deadline!==null))
   throw Error('SOAK_STATE_DIVERGENCE');
 }
 async function join(sockets,excluded=new Set()){
  for(const c of sockets)c.ws.send(JSON.stringify({type:'join',mode:'free',name:c.name,accessToken:auth.issue(c.uid,c.side)}));
  const initial=await Promise.all(sockets.map(c=>take(c,p=>p.event?.type==='start'&&!excluded.has(p.roomId)&&p.revision===0)));
  const groups=new Map();
  initial.forEach((p,i)=>{
   const g=groups.get(p.roomId)??{id:p.roomId,players:Array(4).fill(null),last:p};
   check(g.last.game,p,'live');
   if(g.players[p.seat]||p.deadline!==g.last.deadline||p.game.over||p.game.players.some(x=>x.pos!==0||x.score!==0))
    throw Error('SOAK_BAD_INITIAL');
   g.players[p.seat]=sockets[i];groups.set(p.roomId,g);
  });
  if([...groups.values()].some(r=>r.players.some(c=>!c)))throw Error('SOAK_PARTIAL_ROOM');
  return [...groups.values()];
 }
 async function turn(r){
  const sent=elapsed(),done=traffic.scheduleRoll(sent),prev=r.last,actor=prev.game.current;
  try{
   if(!Number.isInteger(actor)||actor<0||actor>3)throw Error('SOAK_ACTOR');
   r.players[actor].ws.send('{"type":"roll"}');
   const packets=await Promise.all(r.players.map(c=>take(c,p=>p.roomId===r.id&&p.revision===prev.revision+1&&p.event?.type==='roll')));
   const one=packets[0],dice=one.event.dice;
   if(!Number.isInteger(dice)||dice<1||dice>6||one.event.actor!==actor||!isDeepStrictEqual(one.game.board,prev.game.board))
    throw Error('SOAK_ROLL_DIVERGENCE');
   packets.forEach((p,i)=>{
    check(one.game,p,one.game.over?'terminal':'live');
    if(p.seat!==i||!isDeepStrictEqual(one.event,p.event)||p.deadline!==one.deadline)throw Error('SOAK_TURN_DIVERGENCE');
   });
   if(one.game.over&&(one.game.winner!==actor||one.game.players[actor].pos!==100||
       one.game.players[actor].score-prev.game.players[actor].score!==10))throw Error('SOAK_WIN_DIVERGENCE');
   if(!one.game.over&&one.game.current!==(actor+1)%4)throw Error('SOAK_TURN_ORDER');
   const at=elapsed();done('completed',at);
   if(at<duration)report.add({kind:'roll',atMs:at,latencyMs:at-sent});
   r.last=one;
  }catch(e){done('failed',elapsed());throw e;}
 }
 async function lifecycle(r){
  while(withinWindow()){
   await delay(cadence);
   if(!withinWindow())return;
   await turn(r);
   if(!r.last.game.over)continue;
   activeRooms--;finishes++;
   const previous=r;
   const job=rematchChain.then(async()=>{
    if(!withinWindow())return null;
    const t=elapsed(),[g,...extra]=await join(previous.players,new Set([previous.id]));
    if(!g||extra.length)throw Error('SOAK_REMATCH_GROUP');
    activeRooms++;rematches++;
    const at=elapsed();if(at<duration)report.add({kind:'rematch',atMs:at,latencyMs:at-t});
    return g;
   });
   rematchChain=job.catch(()=>{});
   r=await job;if(!r)return;
  }
 }
 try{
  hard=setTimeout(()=>fail('SOAK_BOOT_DEADLINE'),20000);
  const sockets=await Promise.all(m.roster.map(open));
  const initial=await join(sockets);
  clearTimeout(hard);
  if(initial.length!==25)throw Error('SOAK_ROOM_COUNT');
  activeRooms=25;activeAt=performance.now();
  if(m.intake-Date.now()<duration+3000)throw Error('SOAK_INTAKE_TOO_SHORT');
  const allReadyMs=Math.ceil(activeAt-boot);
  sample();
  heartbeat=setInterval(()=>{
   try{
    sample();
    if(!loopback&&withinWindow())console.log('SGSOAK_HEARTBEAT '+JSON.stringify({elapsedMs:Math.floor(elapsed()),activeRooms,sockets:clients.filter(c=>c.ws.readyState===WebSocket.OPEN).length}));
   }catch{fail('SOAK_TELEMETRY');}
  },2000);
  // End new work at the configured duration, then drain in-flight actions.
  cutoff=setTimeout(()=>{ending=true;},duration);
  hard=setTimeout(()=>fail('SOAK_DRAIN_DEADLINE'),duration+12000);
  await Promise.all(initial.map(lifecycle));signal.throwIfAborted();
  return {durationMs:duration,allReadyMs,attempts:clients.length,initialRooms:25,finishes,rematches,
   coverage:traffic.snapshot(),latency:report.snapshot()};
 }finally{
  ending=true;clearInterval(heartbeat);clearTimeout(cutoff);clearTimeout(hard);
  control.abort();for(const c of clients)c.ws.terminate();
 }
}
module.exports={runSoak};
