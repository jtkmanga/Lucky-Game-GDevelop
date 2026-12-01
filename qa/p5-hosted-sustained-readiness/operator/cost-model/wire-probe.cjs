'use strict';
// Loopback transport only. Compares real frame bytes, not provider billing.
const assert=require('node:assert/strict'), {once}=require('node:events');
const {performance}=require('node:perf_hooks'),{setTimeout:sleep}=require('node:timers/promises');
const {WebSocket,WebSocketServer}=require('ws');
const Rules=require(process.argv[2]);
let seed=42;const rand=()=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296;};
const frames=[];
for(let room=0;frames.length<100;room++){
 const game=Rules.create(['ทดสอบหนึ่ง','ทดสอบสอง','ทดสอบสาม','ทดสอบสี่'],'free',rand,1+room%5);
 for(let rev=1;rev<=60&&!game.over&&frames.length<100;rev++){
  const actor=game.current,dice=1+Math.floor(rand()*6),outcome=Rules.turn(game,dice,rand);
  if(game.events.length>40)game.events=game.events.slice(-40);
  if(rev%3===0)frames.push(Buffer.from(JSON.stringify({type:'state',revision:rev,seat:actor,game,event:{type:'roll',actor,dice,outcome},deadline:1796002428157})));
 }
}
async function sample(compress){
 const peers=[];
 const opts={serverNoContextTakeover:true,clientNoContextTakeover:true,threshold:1024,concurrencyLimit:4,zlibDeflateOptions:{level:1}};
 const server=new WebSocketServer({host:'127.0.0.1',port:0,perMessageDeflate:compress?opts:false});
 server.on('connection',ws=>peers.push(ws));await once(server,'listening');
 const client=[],count=64,lat=[],times=[];let resolve,reject,matched=0;
 const checked=new Promise((a,b)=>{resolve=a;reject=b;});checked.catch(()=>{});
 const timer=setTimeout(()=>reject(Error('probe exceeded 8s')),8000);
 try{
  for(let i=0;i<count;i++){
   const c=new WebSocket('ws://127.0.0.1:'+server.address().port,{perMessageDeflate:compress});let received=0;client.push(c);
   c.on('message',data=>{
    try{
     assert.ok(frames[received].equals(data));lat.push(performance.now()-times[received]);received++;matched++;
     if(matched===count*frames.length)resolve();
    }catch(e){reject(e);}
   });
   c.on('error',reject);
  }
  await Promise.all(client.map(c=>once(c,'open')));
  assert.ok(client.every(c=>c.extensions===(compress?'permessage-deflate':'')));
  const begin=peers.map(p=>p._socket.bytesWritten);
  const start=process.cpuUsage();
  for(let i=0;i<frames.length;i++){
   times.push(performance.now());for(const p of peers)p.send(frames[i],{binary:false});
   await sleep(12);
  }
  await checked;
  const bytes=peers.reduce((sum,p,i)=>sum+p._socket.bytesWritten-begin[i],0);
  const cpu=process.cpuUsage(start);lat.sort((a,b)=>a-b);
  return {frames:matched,applicationBytes:frames.reduce((s,b)=>s+b.length,0)*count,wireBytes:bytes,p95LocalMs:+lat[Math.ceil(lat.length*.95)-1].toFixed(2),
    combinedProcessCpuMs:(cpu.user+cpu.system)/1000};
 }finally{
  clearTimeout(timer);for(const c of client)c.terminate();for(const p of peers)p.terminate();
  await new Promise(resolve=>server.close(resolve));
 }
}
(async()=>{
 const plain=await sample(false),deflate=await sample(true);
 assert.equal(plain.frames,deflate.frames);assert.equal(plain.applicationBytes,deflate.applicationBytes);
 console.log(JSON.stringify({loopback:true,connections:64,plain,deflate,reduction:1-deflate.wireBytes/plain.wireBytes}));
})().catch(e=>{console.error(e);process.exitCode=1;});
