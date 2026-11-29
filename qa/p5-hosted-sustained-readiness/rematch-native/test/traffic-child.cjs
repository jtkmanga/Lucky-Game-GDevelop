'use strict';
const {once}=require('node:events'),{WebSocket}=require('ws'),{setTimeout:sleep}=require('node:timers/promises');
if(!process.send||process.env.RAILWAY_ENVIRONMENT_ID!==undefined)throw Error('loopback QA only');
const spec=JSON.parse(process.env.LUCKY_QA_TRAFFIC??'null');
if(spec?.clients?.length!==8||spec.clients.some(c=>!/^ws:\/\/127\.0\.0\.1:\d+\/ws$/.test(c.url)))throw Error('loopback QA only');
const connections=new Set();let rooms=0,badStates=0,finishes=0;
function emit(status){if(process.connected)process.send({status,rooms,badStates,listeners:[0,1].map(i=>[...connections].filter(c=>c.index===i&&c.ws.readyState===WebSocket.OPEN).length)});}
const heartbeat=setInterval(()=>emit('tick'),20);
process.on('SIGTERM',()=>{clearInterval(heartbeat);for(const c of connections)c.ws.terminate();process.exit(0);});
async function start(c,idx){
 const ws=new WebSocket(c.url,{handshakeTimeout:1500,headers:{'x-lucky-qa-admission':c.header},followRedirects:false});
 const s={ws,index:idx%2,ticket:c.ticket,name:c.name,inbox:[]};connections.add(s);
 ws.on('message',d=>{try{if(s.inbox.length>=256)throw Error('limit');s.inbox.push(JSON.parse(d));}catch{badStates++;}});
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
  const r=arr.get(p.roomId)||{id:p.roomId,s:Array(4).fill(null)};
  if(r.s[p.seat]||p.revision!==0)throw Error('bad start');
  r.s[p.seat]=sockets[i];arr.set(p.roomId,r);
 });
 if([...arr.values()].some(r=>r.s.some(s=>!s)))throw Error('partial room');
 return [...arr.values()];
}
async function roll(r,actor,rev,won=false){
 const start=r.s.map(s=>s.inbox.length);
 r.s[actor].ws.send('{"type":"roll"}');
 const got=await Promise.all(r.s.map((s,i)=>wait(s,p=>p.roomId===r.id&&p.revision===rev,start[i])));
 const base=JSON.stringify(got[0].game);
 if(got.some((p,i)=>p.seat!==i||p.game.over!==won||JSON.stringify(p.game)!==base||p.deadline!==got[0].deadline))
  throw Error('state disagrees');
 if(won){finishes++;rooms--;}
}
(async()=>{
 const clients=await Promise.all(spec.clients.map(start));
 const rs=await match(clients);rooms=rs.length;if(rooms!==2)throw Error('expected two rooms');
 emit('rooms-open');
 await sleep(140);
 await Promise.all(rs.map(r=>roll(r,0,1)));
 await roll(rs[0],1,2,true); // third durable turn saturates the hard cap
 await sleep(150);
 const next=await match(rs[0].s,new Set(rs.map(r=>r.id)));
 if(next.length!==1||finishes!==1)throw Error('rematch mismatch');
 rooms++;
 emit('ready-for-cap');
 await sleep(150);
 // Both independent room owners attempt the next legitimate turn. At the
 // cap the server stays alive but the turns cannot commit.
 for(const r of [next[0],rs[1]])r.s[r===rs[1]?1:0].ws.send('{"type":"roll"}');
 await sleep(450);
 if(next[0].s.some(s=>s.inbox.some(p=>p.roomId===next[0].id&&p.revision>0))||
    rs[1].s.some(s=>s.inbox.some(p=>p.roomId===rs[1].id&&p.revision>1)))throw Error('advanced at cap');
 emit('cap-rejected');
})().catch(()=>{badStates++;emit('fault');});
