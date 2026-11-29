'use strict';
const {isDeepStrictEqual}=require('node:util'),{performance}=require('node:perf_hooks');
const {once}=require('node:events'),{WebSocket}=require('ws'),{setTimeout:sleep}=require('node:timers/promises');
if(!process.send||process.env.RAILWAY_ENVIRONMENT_ID!==undefined)throw Error('loopback QA only');
const spec=JSON.parse(process.env.LUCKY_QA_TRAFFIC??'null');
if(spec?.clients?.length!==8||spec.clients.some(c=>!/^ws:\/\/127\.0\.0\.1:\d+\/ws$/.test(c.url)))throw Error('loopback QA only');
const connections=new Set();let rooms=0,badStates=0,finishes=0;
let summary;
function emit(status){if(process.connected)process.send({status,rooms,badStates,...(status==='natural-complete'?{summary}:{}),listeners:[0,1].map(i=>[...connections].filter(c=>c.index===i&&c.ws.readyState===WebSocket.OPEN).length)});}
const heartbeat=setInterval(()=>emit('tick'),20);
process.on('SIGTERM',()=>{clearInterval(heartbeat);for(const c of connections)c.ws.terminate();process.exit(0);});
async function start(c,idx){
 const ws=new WebSocket(c.url,{handshakeTimeout:1500,headers:{'x-lucky-qa-admission':c.header},followRedirects:false});
 const s={ws,index:idx%2,ticket:c.ticket,name:c.name,inbox:[]};connections.add(s);
 ws.on('message',d=>{try{if(s.inbox.length>=280)throw Error('limit');s.inbox.push(JSON.parse(d));}catch{badStates++;}});
 ws.on('error',()=>{badStates++;});await once(ws,'open');return s;
}
async function wait(s,test,offset=0,acceptError=false){
 const end=Date.now()+6500;
 while(Date.now()<end){
  for(const x of s.inbox.slice(offset)){
   if(!acceptError&&x.type==='error')throw Error('server refused QA action');
   if(test(x))return x;
  }
  await sleep(10);
 }
 throw Error('state wait timed out');
}
async function match(sockets,old=new Set()){
 const offsets=sockets.map(s=>s.inbox.length);
 for(const s of sockets)s.ws.send(JSON.stringify({type:'join',mode:'free',name:s.name,accessToken:s.ticket}));
 const ps=await Promise.all(sockets.map((s,i)=>wait(s,p=>p.event?.type==='start'&&!old.has(p.roomId),offsets[i])));
 const arr=new Map();
 ps.forEach((p,i)=>{
  const r=arr.get(p.roomId)||{id:p.roomId,s:Array(4).fill(null),first:p};
  if(r.s[p.seat]||!Number.isInteger(p.seat)||p.seat<0||p.seat>3||p.revision!==0||p.game.current!==0||p.game.over||
    p.game.players.some(q=>q.pos!==0||q.score!==0)||!isDeepStrictEqual(r.first.game,p.game)||p.deadline!==r.first.deadline)throw Error('bad start');
  r.s[p.seat]=sockets[i];arr.set(p.roomId,r);
 });
 if([...arr.values()].some(r=>r.s.some(s=>!s)))throw Error('partial room');
 return [...arr.values()];
}
const lat=[],hist=Array(6).fill(0);
let stateFrames=0;
async function roll(r,prior){
 const actor=prior.game.current,rev=prior.revision+1;
 const start=r.s.map(s=>s.inbox.length),began=performance.now();
 r.s[actor].ws.send('{"type":"roll"}');
 const got=await Promise.all(r.s.map((s,i)=>wait(s,p=>p.type==='state'&&p.roomId===r.id&&p.revision===rev,start[i])));
 const one=got[0],dice=one.event?.dice;
 if(!Number.isInteger(dice)||dice<1||dice>6||
    got.some((p,i)=>p.seat!==i||p.event?.type!=='roll'||p.event.actor!==actor||
      !isDeepStrictEqual(p.event,one.event)||!isDeepStrictEqual(p.game,one.game)||p.deadline!==one.deadline)||
    !isDeepStrictEqual(one.game.board,prior.game.board))throw Error('natural state disagrees');
 if(one.game.over){
  if(one.game.players[actor].pos!==100||one.game.winner!==actor||one.deadline!==null||
   one.game.players[actor].score-prior.game.players[actor].score!==10)throw Error('winner state invalid');
  finishes++;rooms--;
 }else if(one.game.current!==(actor+1)%4||!Number.isSafeInteger(one.deadline))throw Error('natural turn did not advance');
 hist[dice-1]++;stateFrames+=4;lat.push(performance.now()-began);
 return one;
}
async function play(r){
 let p=r.first;
 while(!p.game.over&&p.revision<160){await sleep(125);p=await roll(r,p);}
 if(!p.game.over)throw Error('natural match exceeded cap');
 return p.revision;
}
const stats=values=>{
 const s=values.toSorted((a,b)=>a-b);
 return {n:s.length,p95:Math.ceil(s[Math.ceil(.95*s.length)-1]),p99:Math.ceil(s[Math.ceil(.99*s.length)-1]),max:Math.ceil(s.at(-1))};
};
(async()=>{
 const clients=await Promise.all(spec.clients.map(start));
 const startAt=performance.now();
 const rs=await match(clients);rooms=rs.length;if(rooms!==2)throw Error('expected two rooms');
 emit('rooms-open');
 // Only this fixture preserves each cohort for independent measurements.
 // Actual matchmaking may mix two rejoining cohorts, as in the wave test.
 let lastRematch=Promise.resolve();
 const observations=await Promise.all(rs.map(async r=>{
  const rolls=await play(r);
  await sleep(150);
  const rejoin=lastRematch.then(async()=>{
   const m=performance.now(),[next,...extra]=await match(r.s,new Set(rs.map(x=>x.id)));
   if(!next||extra.length)throw Error('unexpected rematch group');
   rooms++;
   return {next,rematchMs:performance.now()-m};
  });
  lastRematch=rejoin.catch(()=>{});
  const {next,rematchMs}=await rejoin;
  await sleep(150);await roll(next,next.first);
  return {rolls,rematchMs:Math.ceil(rematchMs)};
 }));
 if(finishes!==2||rooms!==2)throw Error('natural requeue missing');
 summary={finishedMatches:finishes,rematches:2,rollsByMatch:observations.map(x=>x.rolls),
  rematchMs:observations.map(x=>x.rematchMs),durationMs:Math.ceil(performance.now()-startAt),
  stateFrames,rollRoomMs:stats(lat),diceHistogram:hist};
 emit('natural-complete');
})().catch(()=>{badStates++;emit('fault');});
