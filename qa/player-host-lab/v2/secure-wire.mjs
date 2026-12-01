// Private loopback metrics: TCP proxy counts encrypted TLS stream bytes by direction.
import https from 'node:https';
import {randomBytes} from 'node:crypto';
import net from 'node:net';
import {once} from 'node:events';
import {createRequire} from 'node:module';
const req=createRequire(import.meta.url);
const {WebSocket,WebSocketServer}=req(process.env.LUCKY_WS_PATH??'ws');
const HEADER_LEN=8;
const ACK_TIMEOUT=5000;
const isProbe=b=>b.length===9&&b[0]===0x51;
export const rollHeader=({epoch,rev})=>{const b=Buffer.alloc(HEADER_LEN);b.writeUInt32BE(epoch);b.writeUInt32BE(rev,4);return b;};
export async function openWire({room,tls,claims,broadcast=false,heartbeat=null,appProgress=false}){
 let fallback=broadcast;
 const auth=new Map(claims.map((x,i)=>[x.wire,{claim:x.claim,i}]));
 const pulse=heartbeat?.({refresh:claim=>room.heartbeat(claim)});
 const web=https.createServer(tls,(_req,res)=>res.writeHead(404).end());
 const wsrv=new WebSocketServer({noServer:true,perMessageDeflate:false,maxPayload:64});
 const upstream=new Set(),downstream=new Set(), wsPeers=new Map(), clients=[];
 const probes=new Map(), appEnabled=new Map();
 const counts={probesSent:0,probesAcked:0,down:0,up:0,rollBodies:0,rollRequests:0,repairResponses:0,snapshotResponses:0};
 web.on('upgrade',(incoming,socket,head)=>{
   const key=incoming.headers.authorization?.match(/^Bearer ([a-f0-9]{48})$/)?.[1];
   const item=auth.get(key);
   if(incoming.url!=='/lab-room'||!item||wsPeers.has(item.i))return socket.destroy();
   auth.delete(key); // single-use, loopback connection fixture
   wsrv.handleUpgrade(incoming,socket,head,ws=>{
     wsPeers.set(item.i,ws);let busy=false;
     ws.on('error',()=>{});ws.on('close',()=>{if(wsPeers.get(item.i)===ws)wsPeers.delete(item.i);});
     pulse?.bind(ws,item.claim);
     ws.on('message',async (b,isBinary)=>{
       if(appProgress&&isBinary&&isProbe(b)){
         const q=probes.get(item.i);
         if(!q||q.ws!==ws||q.expires<=performance.now()||!q.buffer.equals(b))return;
         probes.delete(item.i);
         try{await room.hostProgress(item.claim,q.epoch);counts.probesAcked++;}
         catch(e){if(!['HOST_EPOCH','SESSION'].includes(e.message))ws.close(1011,'progress check');}
         return;
       }
       if(busy||!isBinary||!(b.length===HEADER_LEN||(b.length===HEADER_LEN+1&&(b[8]===1||(pulse&&b[8]===2))))){ws.close(1008,'bad request');return;}
       busy=true;
       try{
         if(b.length===HEADER_LEN+1){
           const repaired=await room.repair(item.claim,{epoch:b.readUInt32BE(0),rev:b.readUInt32BE(4)});
           if(b[8]===2&&repaired.snapshot){counts.snapshotResponses++;ws.send(JSON.stringify({snapshot:repaired.snapshot}));return;}
           if(!repaired.packets||repaired.packets.length!==1)throw Error('SNAPSHOT_REQUIRED');
           counts.repairResponses++;
           ws.send(repaired.packets[0],{binary:true});
           return;
         }
         const packet=await room.roll(item.claim,{epoch:b.readUInt32BE(0),rev:b.readUInt32BE(4)});
         counts.rollRequests++;counts.rollBodies+=packet.length;
         for(const p of (fallback?wsPeers.values():[ws]))p.send(packet,{binary:true});
       }catch(e){ws.send(JSON.stringify({error:/^[A-Z_]+$/.test(e.message)?e.message:'INTERNAL'}));}
       finally{busy=false;}
     });
   });
 });
 web.listen(0,'127.0.0.1');await once(web,'listening');
 const bridge=net.createServer(d=>{
   downstream.add(d);const u=net.connect(web.address().port,'127.0.0.1');upstream.add(u);
   d.setNoDelay(true);u.setNoDelay(true);
   d.on('data',b=>counts.up+=b.length);u.on('data',b=>counts.down+=b.length);
   d.pipe(u);u.pipe(d);
   d.on('close',()=>{u.destroy();downstream.delete(d);});u.on('close',()=>{d.destroy();upstream.delete(u);});
   d.on('error',()=>{});u.on('error',()=>{});
 });
 bridge.listen(0,'127.0.0.1');await once(bridge,'listening');
 function pull(ws,{snapshot=false}={}){
   return new Promise((res,rej)=>{
     const t=setTimeout(()=>finish(Error('TLS_RESPONSE_TIMEOUT')),ACK_TIMEOUT);
     function finish(err,b){clearTimeout(t);ws.off('message',msg);ws.off('close',closed);err?rej(err):res(b);}
     function closed(){finish(Error('TLS_CLOSED'));}
     function msg(b,bin){
       if(appProgress&&bin&&isProbe(b)){ws.once('message',msg);return;}
       if(bin)return finish(snapshot?Error('SNAPSHOT_REQUIRED'):null,b);
       try{const msg=JSON.parse(b);if(snapshot&&msg.snapshot)finish(null,msg.snapshot);else finish(Error(msg.error??'BAD_RESPONSE'));}
       catch(e){finish(e);}
     }
     ws.once('message',msg);ws.once('close',closed);
   });
 }
 async function add(i,control){
   if(control){auth.set(control.wire,{claim:control.claim,i});}
   const c=new WebSocket('wss://127.0.0.1:'+bridge.address().port+'/lab-room',
     {ca:tls.cert,headers:{authorization:'Bearer '+(control??claims[i]).wire},followRedirects:false,perMessageDeflate:false});
   if(appProgress)c.on('message',(b,bin)=>{if(bin&&isProbe(b)&&appEnabled.get(i)!==false)c.send(b,{binary:true});});
   c.on('error',()=>{});clients[i]=c;await once(c,'open');
 }
 async function run(i,inState,active){
   const peers=fallback?active:[i];
   const checked=Promise.all(peers.map(seat=>pull(clients[seat])));
   clients[i].send(rollHeader(inState),{binary:true});
   const out=await checked;
   if(fallback&&out.some(x=>!x.equals(out[0])))throw Error('WS_FANOUT_MISMATCH');
   return out[0];
 }
 async function drop(i){
   const c=clients[i],p=wsPeers.get(i);if(!c||!p)return;
   const closed=once(p,'close');c.terminate();await closed;
 }
 async function repair(i,state,{snapshot=false}={}){
   const checked=pull(clients[i],{snapshot});
   clients[i].send(Buffer.concat([rollHeader(state),Buffer.from([snapshot?2:1])]),{binary:true});
   return checked;
 }
 return {add,drop,run,repair,
   setClientStalledForLab(i,on){if(!pulse||clients[i]?.readyState!==WebSocket.OPEN)throw Error('LAB_CLIENT_STATE');
     if(on)clients[i].pause();else clients[i].resume();},
   appCallbackForLab(i,on){if(!appProgress)throw Error('LAB_PROGRESS');appEnabled.set(i,on);},
   probeForLab(i,epoch){
     const ws=wsPeers.get(i), now=performance.now(), pending=probes.get(i);
     if(!appProgress||ws?.readyState!==WebSocket.OPEN)throw Error('LAB_PROGRESS');
     if(pending?.ws===ws&&pending.expires>now)return;
     const buffer=Buffer.concat([Buffer.from([0x51]),randomBytes(8)]);
     probes.set(i,{buffer,epoch,ws,expires:now+130});counts.probesSent++;
     ws.send(buffer,{binary:true});
   },
   activeCountForLab:()=>wsPeers.size,
   heartbeatCounts:()=>pulse?.counts()??null,setFallback(on){fallback=Boolean(on);},counts:()=>({...counts}),async close(){
   pulse?.stop();
   for(const c of clients)if(c)c.terminate();
   for(const s of [...downstream,...upstream])s.destroy();
   wsrv.close();await Promise.all([new Promise(r=>bridge.close(r)),new Promise(r=>web.close(r))]);
 }};
}
