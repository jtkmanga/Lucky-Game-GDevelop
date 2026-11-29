'use strict';
const {WebSocket}=require('ws');
const {EventEmitter,once}=require('node:events');
const {performance}=require('node:perf_hooks');
function wait(promise,until){
 let handle;
 const ms=Math.floor(until-performance.now());
 if(ms<=0)throw Error('SG20_RUNNER_DEADLINE');
 return Promise.race([promise,new Promise((_,reject)=>{handle=setTimeout(()=>reject(Error('SG20_RUNNER_DEADLINE')),ms);})])
  .finally(()=>clearTimeout(handle));
}
async function runTwenty(m,auth){
 const deadline=performance.now()+Math.min(120000,m.intake-Date.now());
 const clients=[];
 let attempts=0;
 try{
  // Construct no more than the 20 roster sockets, no retries or redirect.
  const pending=m.roster.map((uid,i)=>{
   if(attempts>=20)throw Error('SG20_CLIENT_CAP');
   const side=i%2?'b':'a';
   const headers={'x-lucky-qa-admission':auth.header(side)};
   attempts++;
   const ws=new WebSocket(m.urls[i%2],{followRedirects:false,handshakeTimeout:2000,headers,maxPayload:131072});
   const events=new EventEmitter(),packets=[];
   const c={uid,side,ws,packets,events};
   clients.push(c);
   ws.on('error',()=>{});
   ws.on('message',value=>{
    let packet;
    try{packet=JSON.parse(value.toString());}catch{packet={type:'bad'};}
    if(packets.length>=48){ws.terminate();return;}
    packets.push({...packet,received:performance.now()});events.emit('packet');
   });
   return once(ws,'open');
  });
  await wait(Promise.all(pending),deadline);
  function match(c,test){
   if(c.packets.some(test))return Promise.resolve(c.packets.find(test));
   let receive;
   const p=new Promise((resolve,reject)=>{
    receive=()=>{
     if(c.packets.some(x=>x.type==='error'||x.type==='bad'))return reject(Error('SG20_SERVER_REFUSED'));
     const found=c.packets.find(test);if(found)resolve(found);
    };c.events.on('packet',receive);
   });
   return wait(p,deadline).finally(()=>c.events.off('packet',receive));
  }
  const sent=performance.now();
  clients.forEach(c=>c.ws.send(JSON.stringify({type:'join',mode:'free',accessToken:auth.issue(c.uid,c.side),name:'QA '+(clients.indexOf(c)+1)})));
  const initial=await Promise.all(clients.map(c=>match(c,x=>x.type==='state'&&x.event?.type==='start')));
  const rooms=new Map();
  for(const [i,p] of initial.entries()){
   if(!/^[a-f0-9-]{36}$/.test(p.roomId??'')||p.revision!==0||!Number.isInteger(p.seat)||p.seat<0||p.seat>3||
      !Number.isFinite(p.deadline)||p.deadline<=Date.now())throw Error('SG20_BAD_START_STATE');
   const seats=rooms.get(p.roomId)||Array(4).fill(null);if(seats[p.seat])throw Error('SG20_DUPLICATE_SEAT');
   seats[p.seat]=clients[i];rooms.set(p.roomId,seats);
  }
  if(rooms.size!==5||[...rooms.values()].some(x=>x.some(y=>!y)))throw Error('SG20_BAD_ROOM_COUNT');
  const readyMs=Math.ceil(Math.max(...initial.map(x=>x.received))-sent),lat=[];
  let frames=0;
  for(let i=0;i<4;i++){
   const at=performance.now();
   for(const r of rooms.values())r[i].ws.send(JSON.stringify({type:'roll'}));
   await Promise.all([...rooms].map(async ([id,r])=>{
    const got=await Promise.all(r.map(c=>match(c,p=>p.type==='state'&&p.revision===i+1)));
    const state=JSON.stringify(got[0].game);
    for(const [j,p] of got.entries())if(p.roomId!==id||p.seat!==j||p.event?.type!=='roll'||
      p.event.actor!==i||JSON.stringify(p.game)!==state)throw Error('SG20_DIVERGENT_STATE');
    frames+=4;lat.push(Math.ceil(Math.max(...got.map(p=>p.received))-at));
   }));
  }
  lat.sort((a,b)=>a-b);
  return {attempts,rooms:rooms.size,frames,readyMs,rollP95Ms:lat[Math.ceil(lat.length*.95)-1]};
 }finally{
  // The runner never stays alive to replace disconnected sockets.
  for(const {ws} of clients)if(ws.readyState!==WebSocket.CLOSED)ws.terminate();
 }
}
module.exports={runTwenty};
