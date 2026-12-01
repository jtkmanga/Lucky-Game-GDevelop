import assert from 'node:assert/strict';
import net from 'node:net';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {setTimeout as sleep} from 'node:timers/promises';
import {recipients,fallbackSeats} from './selective.mjs';
const require=createRequire(import.meta.url),{WebSocket}=require(process.env.LUCKY_WS_PATH??'ws');
const rooms=25,turns=80;
const c=fork(new URL('./fanout-server.mjs',import.meta.url),[],{env:{...process.env,LUCKY_V3_ROOMS:String(rooms),LUCKY_V3_TURNS:String(turns)}});
const [{ready:port}]=await once(c,'message');
let meter={down:0,up:0};
const links=new Set();
const bridge=net.createServer(a=>{
 const b=net.connect(port,'127.0.0.1');links.add(a);links.add(b);
 a.setNoDelay(true);b.setNoDelay(true);
 a.on('data',x=>meter.up+=x.length);b.on('data',x=>meter.down+=x.length);a.pipe(b);b.pipe(a);
 a.on('error',()=>b.destroy());b.on('error',()=>a.destroy());
 a.on('close',()=>{links.delete(a);b.destroy();});b.on('close',()=>{links.delete(b);a.destroy();});
});
bridge.listen(0,'127.0.0.1');await once(bridge,'listening');
const clients=[],promises=[],pending=new Map();
let error=null,phase,cmd=0,received=0;
function stats(action,phase){
 const id=++cmd;
 return new Promise(resolve=>{
  const fn=m=>{if(m.id===id){c.off('message',fn);resolve(m);}};c.on('message',fn);c.send({id,action,phase});
 });
}
async function waitFor(confirm){
 const until=performance.now()+5000;
 while(!confirm()){
  if(error)throw error;
  if(performance.now()>until)throw Error('DELIVERY_TIMEOUT');
  await sleep(1);
 }
}
try{
 const ca=readFileSync(process.env.LUCKY_LAB_TLS_CERT);
 for(let r=0;r<rooms;r++){
  const group=[];clients.push(group);
  for(let s=0;s<4;s++){
   const ws=new WebSocket('wss://127.0.0.1:'+bridge.address().port+'/lab/'+r+'/'+s,{ca,perMessageDeflate:false,followRedirects:false});
   group.push(ws);promises.push(once(ws,'open'));
   ws.on('error',e=>{error=e;});
   ws.on('message',(b,binary)=>{
     try{
      assert.ok(binary&&b.length===83);assert.equal(b.readUInt32BE(),phase);assert.equal(b.readUInt32BE(4),r);
      const log=pending.get(r);assert.equal(b.readUInt32BE(8),log.rev);
      assert.ok(log.expect.delete(s),'duplicate or unsolicited copy');
      log.last=performance.now();received++;
     }catch(e){error=e;}
   });
  }
 }
 await Promise.all(promises);
 await sleep(60);
 const results=[];
 // Changing order reduces, but does not remove, JIT and timing bias.
 for(const layer of [0,3,1,2,2,1,3,0]){
   phase=layer;
   const info=await stats('start',layer);
   meter={down:0,up:0};received=0;const p95s=[], at=performance.now();
   for(let rev=1;rev<=turns;rev++){
    const seat=rev%4;
    for(let r=0;r<rooms;r++){
     const start=performance.now();pending.set(r,{rev,start,expect:new Set(recipients(seat,fallbackSeats(seat,layer),[0,1,2,3]))});
     const b=Buffer.alloc(8);b.writeUInt32BE(layer);b.writeUInt32BE(rev,4);
     clients[r][seat].send(b,{binary:true});
    }
    await waitFor(()=>[...pending.values()].every(x=>!x.expect.size));
    for(const x of pending.values())p95s.push(x.last-x.start);
   }
   const elapsedMs=performance.now()-at,done=await stats('done',layer);
   assert.equal(received,rooms*turns*(1+layer));assert.equal(received,done.frames);
   assert.equal(meter.down,107*received);
   assert.equal(meter.up,36*rooms*turns);
   if(error)throw error;
   const p95=p95s.toSorted((a,b)=>a-b)[Math.ceil(.95*p95s.length)-1];
   results.push({extraPeers:layer,measurements:done.count,frames:done.frames,tlsDown:meter.down,tlsUp:meter.up,
    outBytesPerTurn:meter.down/done.count, serverCpuMs:done.cpuMs,rssStart:info.rssStart,rssEnd:done.rssEnd,elapsedMs,localP95Ms:p95});
 }
 console.log(JSON.stringify({scope:'loopback Tls WSS selective fanout only; no public STUN/TURN, authority signing or match work',rooms,connections:rooms*4,results}));
}finally{
 for(const ws of clients.flat())ws.terminate();
 for(const s of links)s.destroy();
 c.kill('SIGTERM');
 await new Promise(res=>bridge.close(res));
}
