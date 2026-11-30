'use strict';
const {isDeepStrictEqual}=require('node:util'),{performance}=require('node:perf_hooks');
const {once,setMaxListeners}=require('node:events'),{WebSocket}=require('ws');
const {setTimeout:sleep}=require('node:timers/promises');
const {coverage}=require('./soak-coverage.cjs'),{createReport}=require('./soak-windows.cjs');
const {failureSummary,frameFailure}=require('./soak-failure.cjs');
const hour=3600000,interval=5000,rematchFrameGap=150,turnMs=20000;
function skipLateness(sent,received){
 // The next server timer could not start before this runner dispatched
 // the preceding roll. Compare two values from the runner's monotonic
 // clock only. Two milliseconds allow timer/date quantization, not clock
 // skew between hosts. State and per-socket packet validation stay strict.
 if(!Number.isFinite(sent)||!Number.isFinite(received)||sent<0||received-sent<turnMs-2)
  throw Error('SOAK_TIMEOUT_EARLY_LOCAL');
 return Math.max(0,received-sent-turnMs);
}
function rematchDelay(players,now){
 // The listener intentionally drops messages <100ms apart on the same
 // socket. A fast winning roll can return before that window expires.
 // Preserve the server limit: pace the first new join once, never resend it.
 return Math.max(0,rematchFrameGap-(now-Math.max(...players.map(c=>c.lastOutboundAt??-Infinity))));
}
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
 let failurePhase='opening',failureDispatchAt,phase='opening',pendingRematches=0;
 let activeAt,cutoff,heartbeat,hard,activeRooms=0,finishes=0,rematches=0,reconnects=0,skips=0,rematchChain=Promise.resolve(), ending=false;
 const elapsed=()=>performance.now()-activeAt;
 const withinWindow=()=>!ending&&!signal.aborted&&elapsed()<duration;
 function fail(code,at=phase,dispatchAt){if(!signal.aborted){failurePhase=at;failureDispatchAt=dispatchAt;control.abort(typeof code==='string'?Error(code):code);}}
 function delay(ms){return sleep(ms,undefined,{signal});}
 function sample(){
  if(!withinWindow())return;
  const n=clients.filter(c=>c.ws.readyState===WebSocket.OPEN).length;
  const plannedReconnects=clients.filter(c=>c.planned&&c.ws.readyState!==WebSocket.OPEN).length;
  traffic.observe({atMs:elapsed(),openSockets:n,activeRooms,plannedReconnects});
  if(n+plannedReconnects!==100)fail('SOAK_CONNECTIVITY_LOSS');
 }
 function frame(c,p){
  const failure=frameFailure(p);if(failure)return fail(failure,c.intentPhase,c.lastOutboundAt);
  if(p.type!=='state')return;
  if(c.inbox.length>=5)return fail('SOAK_INBOX_OVERFLOW',c.intentPhase,c.lastOutboundAt);
  c.inbox.push(p);
 }
 async function wire(c){
  const side=c.side,headers={'x-lucky-qa-admission':auth.header(side)};
  const ws=new WebSocket(m.urls[side==='a'?0:1],{headers,followRedirects:false,handshakeTimeout:5000,maxPayload:131072});
  c.ws=ws;
  ws.on('close',()=>{if(!ending&&c.ws===ws&&!c.planned)fail('SOAK_SOCKET_CLOSED');});
  ws.on('error',()=>{if(!ending&&c.ws===ws)fail('SOAK_SOCKET_ERROR');});
  ws.on('message',raw=>{if(c.ws===ws)try{frame(c,JSON.parse(raw.toString()));}catch{fail('SOAK_BAD_FRAME');}});
  await once(ws,'open',{signal});return c;
 }
 function sendIntent(c,body,at){c.intentPhase=at;c.lastOutboundAt=performance.now();c.ws.send(body);}
 async function open(uid,i){
  const c={uid,side:i%2?'b':'a',inbox:[],name:'QA player '+(i+1),planned:false};clients.push(c);
  return wire(c);
 }
 async function take(c,want,waitMs=9500){
  const until=performance.now()+waitMs;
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
  for(const c of sockets)sendIntent(c,JSON.stringify({type:'join',mode:'free',name:c.name,accessToken:auth.issue(c.uid,c.side)}),excluded.size?'rematch':'initial-join');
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
   sendIntent(r.players[actor],'{"type":"roll"}','roll');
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
   const at=elapsed();
   if(at<duration)report.add({kind:'roll',atMs:at,latencyMs:at-sent});
   done('completed',at);
   r.last=one;r.lastRollSentAt=sent;
  }catch(e){done('failed',elapsed());throw e;}
 }
 async function exercise(r){
  const p=r.last,seat=(p.game.current+1)%4,c=r.players[seat],old=c.ws;
  const earliest=r.lastRollSentAt+turnMs,now=elapsed();
  if(!Number.isFinite(earliest)||now>earliest-6500||earliest+3200>=duration)return;
  c.planned=true;const started=elapsed();
  try{
   const closed=once(old,'close',{signal});old.close();
   // Bounded close, not a retry or a new concurrent socket allocation.
   let timer;
   try{await Promise.race([closed,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('SOAK_RECONNECT_CLOSE')),1700);})]);}
   finally{clearTimeout(timer);}
   sample();
   await wire(c);
   sendIntent(c,JSON.stringify({type:'join',mode:'free',name:c.name,resumeRoomId:r.id,accessToken:auth.issue(c.uid,c.side,r.id)}),'resume');
   const resumed=await take(c,x=>x.event?.type==='resume'&&x.roomId===r.id&&x.revision===p.revision,6200);
   check(p.game,resumed,'live');
   if(resumed.seat!==seat||resumed.deadline!==p.deadline)throw Error('SOAK_RESUME_DIVERGENCE');
   reconnects++;
   let at=elapsed();if(at<duration)report.add({kind:'resume',atMs:at,latencyMs:at-started});
   c.planned=false;
   const packets=await Promise.all(r.players.map(x=>take(x,v=>v.roomId===r.id&&v.revision===p.revision+1&&v.event?.type==='timeout',23000)));
   const one=packets[0];
   const timeoutObserved=elapsed(),lateness=skipLateness(r.lastRollSentAt,timeoutObserved);
   if(one.game.over||one.game.current!==(p.game.current+1)%4||
     !isDeepStrictEqual(one.game.players,p.game.players)||!isDeepStrictEqual(one.game.board,p.game.board))
    throw Error('SOAK_TIMEOUT_DIVERGENCE');
   packets.forEach((v,i)=>{
    check(one.game,v,'live');if(v.seat!==i||v.deadline!==one.deadline)throw Error('SOAK_TIMEOUT_DIVERGENCE');
   });
   skips++;r.last=one;
   if(timeoutObserved<duration)report.add({kind:'skip',atMs:timeoutObserved,latencyMs:lateness});
  }finally{c.planned=false;}
 }
 async function lifecycle(r,index){
  let exercised=false;
  while(withinWindow()){
   await delay(cadence);
   if(!withinWindow())return;
   try{await turn(r);}catch(e){fail(e,'roll',Math.max(...r.players.map(c=>c.lastOutboundAt??-Infinity)));throw e;}
   if(!r.last.game.over){
    const due=loopback?(fixture?.exercise===true&&index===0):elapsed()>=45000+index*120000;
    if(!exercised&&due){try{await exercise(r);}catch(e){fail(e,'resume');throw e;}exercised=true;}
    continue;
   }
   activeRooms--;finishes++;
   const previous=r;pendingRematches++;
   const job=rematchChain.then(async()=>{
    if(!withinWindow())return null;
    const t=elapsed(),wait=rematchDelay(previous.players,performance.now());
    if(wait>0)await delay(Math.ceil(wait));
    if(!withinWindow())return null;
    const [g,...extra]=await join(previous.players,new Set([previous.id]));
    if(!g||extra.length)throw Error('SOAK_REMATCH_GROUP');
    activeRooms++;rematches++;
    const at=elapsed();if(at<duration)report.add({kind:'rematch',atMs:at,latencyMs:at-t});
    return g;
   }).finally(()=>{pendingRematches--;});
   rematchChain=job.catch(()=>{});
   try{r=await job;}catch(e){fail(e,'rematch',Math.max(...previous.players.map(c=>c.lastOutboundAt??-Infinity)));throw e;}if(!r)return;
  }
 }
 try{
  hard=setTimeout(()=>fail('SOAK_BOOT_DEADLINE'),20000);
  const sockets=await Promise.all(m.roster.map(open));
  phase='initial-join';
  const initial=await join(sockets);
  clearTimeout(hard);
  if(initial.length!==25)throw Error('SOAK_ROOM_COUNT');
  activeRooms=25;activeAt=performance.now();phase='play';
  if(m.intake-Date.now()<duration+3000)throw Error('SOAK_INTAKE_TOO_SHORT');
  const allReadyMs=Math.ceil(activeAt-boot);
  sample();
  heartbeat=setInterval(()=>{
   try{
    sample();
    if(!loopback&&withinWindow())console.log('SGSOAK_HEARTBEAT '+JSON.stringify({run:m.run,elapsedMs:Math.floor(elapsed()),activeRooms,reconnects,skips,sockets:clients.filter(c=>c.ws.readyState===WebSocket.OPEN).length}));
   }catch{fail('SOAK_TELEMETRY');}
  },2000);
  // End new work at the configured duration, then drain in-flight actions.
  cutoff=setTimeout(()=>{ending=true;phase='drain';},duration);
  hard=setTimeout(()=>fail('SOAK_DRAIN_DEADLINE'),duration+12000);
  await Promise.all(initial.map(lifecycle));signal.throwIfAborted();
  return {run:m.run,durationMs:duration,allReadyMs,attempts:clients.length,initialRooms:25,finishes,rematches,reconnects,skips,
   coverage:traffic.snapshot(),latency:report.snapshot()};
 }catch(e){
  if(!loopback)console.error('SGSOAK_RUNNER_FAILURE '+JSON.stringify({run:m.run,...failureSummary({
   reason:signal.reason??e,phase:signal.aborted?failurePhase:phase,
   elapsedMs:Math.floor(activeAt===undefined?performance.now()-boot:elapsed()),
   sinceDispatchMs:Number.isFinite(failureDispatchAt)?Math.floor(performance.now()-failureDispatchAt):null,
   activeRooms,finishes,rematches,pendingRematches,reconnects,skips,coverage:traffic.snapshot(),latency:report.snapshot()
  })}));
  throw e;
 }finally{
  ending=true;clearInterval(heartbeat);clearTimeout(cutoff);clearTimeout(hard);
  control.abort();for(const c of clients)c.ws.terminate();
 }
}
module.exports={runSoak,rematchDelay,skipLateness};
