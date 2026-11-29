'use strict';
const {WebSocket}=require('ws');
const {EventEmitter,once}=require('node:events');
const {performance}=require('node:perf_hooks');
const {isDeepStrictEqual}=require('node:util');
const {setTimeout:sleep}=require('node:timers/promises');
const {getBoard}=require('./backend/railway/board-maps.cjs');
const PLAYERS=100, ROOMS=25, TURNS=4, MAX_RUNTIME=120000;
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
let started=false;
function topology(seats){
 const hist={'4+0':0,'3+1':0,'2+2':0};
 const sides={a:0,b:0};
 for(const room of seats){
  if(room.length!==4 || !Array.from(room).every(s=>s?.side==='a'||s?.side==='b'))throw Error('SG100_INCOMPLETE_ROOM');
  const a=room.filter(s=>s.side==='a').length;
  sides.a+=a;sides.b+=4-a;
  hist[[ '4+0','3+1','2+2','3+1','4+0' ][a]]++;
 }
 if(sides.a!==50||sides.b!==50||hist['3+1']+hist['2+2']===0)throw Error('SG100_TOPOLOGY_REJECTED');
 return {sides,hist};
}
function verifyFrame(group,{roomId,revision,now}){
 const first=group[0], deadline=first?.deadline, game=first?.game, start=revision===0;
 if(group.length!==4||!UUID.test(roomId??'')||!Number.isSafeInteger(deadline)||deadline<=now||
    !game||![1,2,3,4,5].includes(game.board?.id)||game.map!==game.board.id||
    game.board.version!==1)
  throw Error('SG100_BAD_STATE');
 const board=getBoard(game.map);
 if(!isDeepStrictEqual(board.snakes,game.board.snakes)||!isDeepStrictEqual(board.ladders,game.board.ladders))
  throw Error('SG100_BAD_BOARD');
 for(const [seat,p] of group.entries()){
  if(p?.type!=='state'||p.roomId!==roomId||p.seat!==seat||p.revision!==revision||
     p.deadline!==deadline||p.event?.type!==(start?'start':'roll')||
     (!start&&p.event.actor!==revision-1)||!isDeepStrictEqual(p.game,game))
   throw Error('SG100_DIVERGENT_STATE');
 }
}
function firstTurnSlack(deadlines,now){
 const min=Math.min(...deadlines)-now;
 if(deadlines.length!==ROOMS||!Number.isSafeInteger(min)||min<1000)throw Error('SG100_INITIAL_TURN_WINDOW_SHORT');
 return min;
}
function latency(values){
 if(values.length!==ROOMS*TURNS||values.some(v=>!Number.isFinite(v)||v<0))throw Error('SG100_BAD_SAMPLES');
 const sorted=values.toSorted((a,b)=>a-b);
 return {n:sorted.length,p95Ms:Math.ceil(sorted[Math.ceil(sorted.length*.95)-1]),
  p99Ms:Math.ceil(sorted[Math.ceil(sorted.length*.99)-1]),maxMs:Math.ceil(sorted.at(-1))};
}
async function runHundred(m,auth){
 if(started)throw Error('SG100_RUNNER_ALREADY_STARTED');
 if(!Array.isArray(m?.roster)||m.roster.length!==PLAYERS||new Set(m.roster).size!==PLAYERS||
   m.roster.some(x=>!UUID.test(x))||!Array.isArray(m.urls)||m.urls.length!==2||m.urls[0]===m.urls[1]||
   !Number.isSafeInteger(m.intake)||m.intake<=Date.now())throw Error('SG100_RUNNER_SCOPE_REJECTED');
 started=true;
 const budget=Math.min(MAX_RUNTIME,m.intake-Date.now());
 const stopAt=performance.now()+budget, controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(Error('SG100_RUNNER_DEADLINE')),budget);
 const clients=[];
 let attempts=0,opened=0;
 function fail(code){controller.abort(Error(code));}
 function match(c,test){
  const signal=controller.signal;
  return new Promise((resolve,reject)=>{
   function clear(){c.events.off('packet',receive);signal.removeEventListener('abort',cancel);}
   function cancel(){clear();reject(signal.reason);}
   function receive(){
    const packet=c.packets.find(test);
    if(packet){clear();resolve(packet);}
   }
   if(signal.aborted)return cancel();
   c.events.on('packet',receive);
   signal.addEventListener('abort',cancel,{once:true});
   receive();
  });
 }
 // Up to 100 concurrent, authenticated fixture sockets. No redirects or retries.
 try{
  controller.signal.throwIfAborted();
  require('node:events').setMaxListeners(PLAYERS+2,controller.signal);
  await Promise.all(m.roster.map(async(uid,i)=>{
   if(attempts>=PLAYERS)throw Error('SG100_CLIENT_CAP');
   const side=i%2?'b':'a',headers={'x-lucky-qa-admission':auth.header(side)};
   attempts++;
   const ws=new WebSocket(m.urls[i%2],{followRedirects:false,handshakeTimeout:5000,headers,maxPayload:16384});
   const c={uid,side,ws,packets:[],count:0,events:new EventEmitter()};
   clients.push(c);
   ws.on('error',()=>fail('SG100_SOCKET_ERROR'));
   ws.on('close',()=>fail('SG100_SOCKET_CLOSED'));
   ws.on('message',raw=>{
    let packet;
    try{packet=JSON.parse(raw.toString());}catch{return fail('SG100_BAD_PACKET');}
    if(!packet||typeof packet.type!=='string'||packet.type==='error')return fail('SG100_SERVER_REFUSED');
    if(++c.count>128)return fail('SG100_PACKET_CAP');
    if(packet.type!=='state')return;
    if(c.packets.length>=8)return fail('SG100_STATE_CAP');
    if(c.packets.some(p=>p.revision===packet.revision))return fail('SG100_DUPLICATE_STATE');
    c.packets.push({...packet,received:performance.now()});c.events.emit('packet');
   });
   await once(ws,'open',{signal:controller.signal});
   opened++;
  }));
  const sent=performance.now(),sentWall=Date.now();
  clients.forEach((c,i)=>c.ws.send(JSON.stringify({type:'join',mode:'free',accessToken:auth.issue(c.uid,c.side),name:'QA '+(i+1)})));
  const initial=await Promise.all(clients.map(c=>match(c,x=>x.type==='state'&&x.revision===0)));
  const rooms=new Map();
  for(const [i,p] of initial.entries()){
   if(!UUID.test(p.roomId??'')||!Number.isInteger(p.seat)||p.seat<0||p.seat>3)throw Error('SG100_BAD_START_SEAT');
   const room=rooms.get(p.roomId)||{clients:Array(4).fill(null),frames:Array(4).fill(null)};
   if(room.clients[p.seat])throw Error('SG100_DUPLICATE_SEAT');
   room.clients[p.seat]=clients[i];room.frames[p.seat]=p;rooms.set(p.roomId,room);
  }
  if(rooms.size!==ROOMS)throw Error('SG100_BAD_ROOM_COUNT');
  for(const [roomId,room] of rooms)verifyFrame(room.frames,{roomId,revision:0,now:sentWall});
  const roomReady=Array.from(rooms.values(),r=>Math.max(...r.frames.map(p=>p.received)));
  const firstRoomReadyMs=Math.ceil(Math.min(...roomReady)-sent);
  const roomReadySpreadMs=Math.ceil(Math.max(...roomReady)-Math.min(...roomReady));
  const {sides,hist}=topology(Array.from(rooms.values(),r=>r.clients));
  const readyMs=Math.ceil(Math.max(...initial.map(x=>x.received))-sent),lat=[];
  let frames=0, firstTurnSlackMs, maxDispatchSkew=0;
  for(let i=0;i<TURNS;i++){
   // The listener discards work during an in-progress command and throttles
   // the same socket at 100 ms. Let the last join/roll finish before sending.
   await sleep(150,undefined,{signal:controller.signal});
   const at=performance.now();
   if(at>=stopAt)throw Error('SG100_RUNNER_DEADLINE');
   if(i===0)firstTurnSlackMs=firstTurnSlack(Array.from(rooms.values(),r=>r.frames[0].deadline),Date.now());
   let firstDispatch, lastDispatch;
   for(const r of rooms.values()){
    lastDispatch=performance.now();firstDispatch??=lastDispatch;
    r.clients[i].ws.send('{"type":"roll"}');
   }
   maxDispatchSkew=Math.max(maxDispatchSkew,lastDispatch-firstDispatch);
   await Promise.all(Array.from(rooms,async ([roomId,r])=>{
    const got=await Promise.all(r.clients.map(c=>match(c,p=>p.type==='state'&&p.revision===i+1)));
    verifyFrame(got,{roomId,revision:i+1,now:Date.now()});
    frames+=4;
    lat.push(Math.max(...got.map(p=>p.received))-at);
   }));
  }
  controller.signal.throwIfAborted();
  return {attempts,opened,rooms:rooms.size,initialFrames:initial.length,rollFrames:frames,readyMs,
   firstRoomReadyMs,roomReadySpreadMs,firstTurnSlackMs,maxWaveDispatchSkewMs:Math.ceil(maxDispatchSkew),
   openedBySide:sides,roomTopology:hist,rollRoomLatency:latency(lat)};
 }finally{
  clearTimeout(timer);
  controller.abort(Error('SG100_RUNNER_FINISHED'));
  for(const {ws} of clients)if(ws.readyState!==WebSocket.CLOSED)ws.terminate();
 }
}
module.exports={runHundred,verifyFrame,topology,latency,firstTurnSlack};
