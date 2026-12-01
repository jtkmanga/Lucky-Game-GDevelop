// Same authenticated-event payloads; only server topology and encoding vary.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {encode,decode} from './packed-receipt.mjs';
const need=createRequire(import.meta.url);
const {WebSocket,WebSocketServer}=need(process.env.LUCKY_WS_PATH??'ws');
const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
const ctx={room:'lucky-qa-wire',origin:1800000000000};
const ENC=new TextEncoder();
const events=[];
for(let rev=1;rev<=120;rev++){
 const evt={room:ctx.room,epoch:1,rev,actor:rev%4,kind:'roll',dice:rev%6+1,salt:(rev*2718281)>>>0,deadline:ctx.origin+20000+rev*5300};
 const body={kind:'event',data:evt};
 const sig=Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key.privateKey,ENC.encode(JSON.stringify(body)))).toString('base64url');
 events.push({plain:Buffer.from(JSON.stringify({...body,sig})),binary:await encode(ctx,evt,key.privateKey),evt});
}
async function measure(kind,fanout){
 const peers=[],clients=[];
 const server=new WebSocketServer({host:'127.0.0.1',port:0,perMessageDeflate:false});
 server.on('connection',s=>peers.push(s));await once(server,'listening');
 try{
  let count=0;
  const settled=[];
  for(let i=0;i<fanout;i++){
   const ws=new WebSocket('ws://127.0.0.1:'+server.address().port,{perMessageDeflate:false});
   clients.push(ws);await once(ws,'open');
   let seq=0;
   const got=new Promise((resolve,reject)=>{
    ws.on('error',reject);ws.on('message',(b,binary)=>{
     try{
      const frame=events[seq++];
      assert.equal(binary,kind==='binary');
      assert.ok(b.equals(frame[kind]));
      if(kind==='binary')settled.push(decode(ctx,b,key.publicKey).then(x=>assert.deepEqual(x,frame.evt)));
      count++;
      if(seq===events.length)resolve();
     }catch(e){reject(e);}
    });
   });
   ws.verified=got;
  }
  const wrote=()=>peers.reduce((n,x)=>n+x._socket.bytesWritten,0);
  const before=wrote();
  for(const e of events)for(const p of peers)p.send(e[kind],{binary:kind==='binary'});
  await Promise.all(clients.map(x=>x.verified));
  await Promise.all(settled);
  const bytes=wrote()-before;
  assert.equal(count,fanout*events.length);
  return {encoding:kind,fanout,verifiedFrames:count,bytes,bytesPerTurn:bytes/events.length};
 }finally{
  for(const c of clients)c.terminate();
  for(const p of peers)p.terminate();
  await new Promise(resolve=>server.close(resolve));
 }
}
const rows=[];
for(const kind of ['plain','binary'])for(const fanout of [1,4])rows.push(await measure(kind,fanout));
console.log(JSON.stringify({scope:'localhost WebSocket frame bytes, no IP/TLS/HTTP/setup/DB/TURN; fixed control-plane events',turns:events.length,rows}));
