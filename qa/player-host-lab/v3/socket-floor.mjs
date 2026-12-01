// Lower-bound server-side retained memory for idle WSS with no room/game/auth
// payloads, no external connections or hosted traffic.
import https from 'node:https';
import http from 'node:http';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';
const plain=process.env.LUCKY_V3_PLAIN==='1';
const require=createRequire(import.meta.url),{WebSocket,WebSocketServer}=require(process.env.LUCKY_WS_PATH??'ws');
if(process.argv.includes('--child')){
 const srv=plain?http.createServer():https.createServer({key:readFileSync(process.env.LUCKY_LAB_TLS_KEY),cert:readFileSync(process.env.LUCKY_LAB_TLS_CERT)});
 const wss=new WebSocketServer({server:srv,maxPayload:32,perMessageDeflate:false});
 wss.on('connection',ws=>ws.on('error',()=>{}));
 srv.listen(0,'127.0.0.1',()=>process.send({port:srv.address().port}));
 process.on('message',async msg=>{
  if(msg!=='measure')return;
  global.gc?.();
  const start=process.cpuUsage();
  await sleep(750);
  const cpu=process.cpuUsage(start),m=process.memoryUsage();
  process.send({count:wss.clients.size,rss:m.rss,heapUsed:m.heapUsed,external:m.external,idleCpuUs:cpu.user+cpu.system,idleSampleMs:750});
 });
}else{
 const c=fork(new URL(import.meta.url),['--child'],{execArgv:['--expose-gc']});
 const [{port}]=await once(c,'message'),all=[],samples=[];
 try{
  const ca=readFileSync(process.env.LUCKY_LAB_TLS_CERT);
  async function add(){
   const w=new WebSocket((plain?'ws':'wss')+'://127.0.0.1:'+port,{ca,perMessageDeflate:false,handshakeTimeout:7000,followRedirects:false});
   w.on('error',()=>{});all.push(w);await once(w,'open');
  }
  for(const count of (plain?[0,100,1000,2500,10000]:[0,100,1000,2500])){
   while(all.length<count)await Promise.all(Array.from({length:Math.min(48,count-all.length)},add));
   const response=once(c,'message');c.send('measure');
   const [s]=await response;assert.equal(s.count,count);samples.push(s);
  }
  console.log(JSON.stringify({scope:'idle sockets only, child server RSS, localhost, no authority or heartbeat; not hosted capacity',transport:plain?'plain-ws':'tls-in-node',samples}));
 }finally{for(const w of all)w.terminate();c.kill('SIGTERM');}
}
