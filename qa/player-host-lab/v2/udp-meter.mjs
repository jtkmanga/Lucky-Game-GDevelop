// Test-only UDP link emulator and counter. Binds both sides to loopback.
// Does not run STUN/TURN for other hosts or log packet bytes.
import dgram from 'node:dgram';
import {once} from 'node:events';
export async function openRelayMeter(port,{base=0,jitter=0,dropEvery=0}={}){
 const f=dgram.createSocket('udp4'), sockets=new Map(),timers=new Set();
 const counts={turnUp:0,turnDown:0,deliveredDown:0,deliveredUp:0,droppedUp:0,droppedDown:0,mappings:0};
 let closed=false,shape=false,idx=0;
 function forward(dir,body,deliver){
   const upper=dir==='up'?'Up':'Down';counts['turn'+upper]+=body.length;
   const at=++idx;
   if(shape&&dropEvery&&at%dropEvery===0){counts['dropped'+upper]++;return;}
   const ms=shape?base+(Math.imul(at,39187)>>>0)%(1+jitter):0;
   const run=()=>{if(closed)return;counts['delivered'+upper]+=body.length;deliver(body);};
   if(!ms)run();
   else{const t=setTimeout(()=>{timers.delete(t);run();},ms);timers.add(t);}
 }
 f.on('message',(b,peer)=>{
   if(peer.address!=='127.0.0.1')return;
   let s=sockets.get(peer.port);
   if(!s){
     if(sockets.size>=60)return;
     s=dgram.createSocket('udp4');sockets.set(peer.port,s);counts.mappings++;
     s.on('error',()=>{});
     s.on('message',(a,src)=>{if(src.address==='127.0.0.1'&&src.port===port)
       forward('down',a,buf=>f.send(buf,peer.port,'127.0.0.1',()=>{}));});
     s.bind(0,'127.0.0.1',()=>{if(!closed)forward('up',b,buf=>s.send(buf,port,'127.0.0.1',()=>{}));});
     return;
   }
   forward('up',b,buf=>s.send(buf,port,'127.0.0.1',()=>{}));
 });
 f.bind(0,'127.0.0.1');await once(f,'listening');
 return {port:f.address().port,shapeOn(){shape=true;},sample:()=>({...counts}),close(){
   if(closed)return;closed=true;
   for(const t of timers)clearTimeout(t);
   for(const s of sockets.values())s.close();
   f.close();
 }};
}
