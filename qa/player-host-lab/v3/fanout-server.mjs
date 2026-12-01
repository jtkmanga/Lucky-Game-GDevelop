// Child process so Railway-side CPU and RSS exclude simulated clients/meter.
// Lab fixture only; never bind to a public address.
import https from 'node:https';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {recipients,fallbackSeats} from './selective.mjs';
const require=createRequire(import.meta.url);
const {WebSocketServer}=require(process.env.LUCKY_WS_PATH??'ws');
const rooms=Number(process.env.LUCKY_V3_ROOMS), turns=Number(process.env.LUCKY_V3_TURNS);
if(rooms!==25||turns!==80)throw Error('LAB_SCOPE');
const sockets=Array.from({length:rooms},()=>[null,null,null,null]);
const next=Array(rooms).fill(1);
let count=0,frames=0, phase=null, baseline=null;
const server=https.createServer({key:readFileSync(process.env.LUCKY_LAB_TLS_KEY),cert:readFileSync(process.env.LUCKY_LAB_TLS_CERT)},(_q,r)=>r.writeHead(404).end());
const wss=new WebSocketServer({noServer:true,maxPayload:32,perMessageDeflate:false});
server.on('upgrade',(req,socket,head)=>{
 const m=req.url.match(/^\/lab\/(\d{1,2})\/([0-3])$/);
 if(!m||Number(m[1])>=rooms||sockets[Number(m[1])][Number(m[2])])return socket.destroy();
 const room=Number(m[1]), seat=Number(m[2]);
 wss.handleUpgrade(req,socket,head,ws=>{
   sockets[room][seat]=ws;
   ws.on('error',()=>{});
   ws.on('message',(b,isBinary)=>{
     if(phase===null||!isBinary||b.length!==8||b.readUInt32BE()!==phase||b.readUInt32BE(4)!==next[room]||next[room]%4!==seat)
       return ws.close(1008,'scope');
     const rev=next[room]++;
     const packet=Buffer.alloc(83); // Same size as signed V2; no rule/signature work in this microbench.
     packet.writeUInt32BE(phase,0);packet.writeUInt32BE(room,4);packet.writeUInt32BE(rev,8);
     const targets=recipients(seat,fallbackSeats(seat,phase),[0,1,2,3]);
     for(const s of targets)sockets[room][s].send(packet,{binary:true});
     count++;frames+=targets.length;
   });
 });
});
process.on('message',m=>{
 if(m.action==='start'){
   if(![0,1,2,3].includes(m.phase)||sockets.flat().some(s=>!s))throw Error('LAB_ROUTE');
   phase=m.phase;count=frames=0;next.fill(1);baseline=process.cpuUsage();
   process.send({id:m.id,rssStart:process.memoryUsage().rss});
 }else if(m.action==='done'){
   if(count!==rooms*turns)throw Error('TURNS_LOST');
   const cpu=process.cpuUsage(baseline);
   process.send({id:m.id,frames,count,cpuMs:(cpu.user+cpu.system)/1000,rssEnd:process.memoryUsage().rss});
 }
});
server.listen(0,'127.0.0.1',()=>process.send({ready:server.address().port}));
