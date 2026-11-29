'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const http=require('node:http');
const {WebSocketServer}=require('ws');
const {makeRamp,roomTiming}=require('./capacity-ramp.cjs');

async function fixture(t,{hold=false}={}){
 const server=http.createServer(), wss=new WebSocketServer({noServer:true});
 const held=[];let hits=0,release=!hold;
 server.on('upgrade',(req,socket,head)=>{
  hits++;
  const accept=()=>{if(!socket.destroyed)wss.handleUpgrade(req,socket,head,()=>{});};
  if(release)accept(); else held.push(accept);
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const url="ws://127.0.0.1:"+server.address().port+"/ws";
 const ramp=makeRamp(url);
 t.after(()=>{ramp.stop();for(const ws of wss.clients)ws.terminate();wss.close();return new Promise(r=>server.close(r));});
 return {ramp,url,hits:()=>hits,release:()=>{release=true;held.splice(0).forEach(fn=>fn());}};
}

test('caps connecting, open and closing sockets before any 21st upgrade',async t=>{
 const f=await fixture(t,{hold:true}),r=f.ramp;
 const group=Array.from({length:20},()=>r.connect());
 const opened=group.map(x=>once(x.ws,'open'));
 assert.equal(r.connect(),null);assert.equal(r.snapshot().connecting,20);
 assert.equal(r.snapshot().attempts,20);
 f.release();await Promise.all(opened);assert.equal(f.hits(),20);
 const a=group[0];a.confirmAuthenticated('p0');a.confirmSeat('r0',0);
 const closed=new Promise(resolve=>a.ws.once('close',resolve));a.close();
 assert.equal(r.connect(),null);assert.equal(r.snapshot().closing,1);
 assert.equal(r.snapshot().authenticated,0);await closed;
 const replacement=r.connect(); await once(replacement.ws,'open');
 replacement.confirmAuthenticated('p0');replacement.confirmSeat('r0',0);
 assert.equal(f.hits(),21);assert.equal(r.snapshot().peak,20);
});
test('requires authenticated and complete rooms before raising ceiling; 101st does not upgrade',async t=>{
 const f=await fixture(t),r=f.ramp, group=Array.from({length:20},()=>r.connect());
 await Promise.all(group.map(x=>once(x.ws,'open')));
 assert.throws(()=>r.promote(),/incomplete/);
 group.forEach((x,i)=>{x.confirmAuthenticated('p'+i);x.confirmSeat('r'+(i>>2),i%4);});
 assert.equal(r.snapshot().readyRooms,5);r.promote();
 const extra=Array.from({length:80},()=>r.connect());assert.equal(r.connect(),null);
 await Promise.all(extra.map(x=>once(x.ws,'open')));
 assert.equal(f.hits(),100);assert.equal(r.snapshot().peak,100);
 assert.equal(r.snapshot().authenticated,20);assert.equal(r.snapshot().readyRooms,5);
 r.stop();assert.equal(r.connect(),null);assert.equal(r.snapshot().closing,100);
});
test('rejects duplicate account and seats and keeps readiness distinct',async t=>{
 const {ramp:r}=await fixture(t);const a=r.connect(),b=r.connect(),c=r.connect();
 await Promise.all([a,b,c].map(x=>once(x.ws,'open')));
 assert.throws(()=>a.confirmSeat('r0',0),/Invalid/);
 a.confirmAuthenticated('a');assert.throws(()=>b.confirmAuthenticated('a'),/Invalid/);
 b.confirmAuthenticated('b');a.confirmSeat('r0',0);
 assert.throws(()=>b.confirmSeat('r0',0),/Invalid/);
 assert.equal(r.snapshot().authenticated,2);assert.equal(r.snapshot().readyRooms,0);
});
test('rejects non-loopback targets and reports room max and sample size',()=>{
 for(const url of ['ws://localhost:1000/ws','wss://127.0.0.1:1000/ws','ws://127.0.0.1:1000/ws?x=1','ws://example.com:1000/ws']) assert.throws(()=>makeRamp(url),/Loopback/);
 assert.deepEqual(roomTiming([9,1,3,5,7]),{n:5,p50:5,p95:9,max:9});
});
test('an aborted handshake retains its slot until the close event',async t=>{
 const {ramp:r}=await fixture(t);
 const group=Array.from({length:20},()=>r.connect());
 const before=r.snapshot().opens;
 const closed=new Promise(resolve=>group[0].ws.once('close',resolve));
 group[0].close();
 assert.equal(r.snapshot().closing,1);
 assert.equal(r.snapshot().reserved,20);
 assert.equal(r.connect(),null);
 await closed;assert.equal(r.snapshot().reserved,19);
 assert.equal(r.snapshot().opens,before);
 const next=r.connect();await once(next.ws,'open');assert.equal(r.snapshot().peak,20);
});
test('one ceiling is shared by both independent listeners',async t=>{
 const fixtures=await Promise.all(Array.from({length:2},()=>fixture(t)));
 const urls=fixtures.map(f=>f.url);
 assert.throws(()=>makeRamp([urls[0],urls[0]]),/Distinct/);
 const ramp=makeRamp(urls);
 t.after(()=>ramp.stop());
 assert.throws(()=>ramp.connect(2),/Unknown/);
 const batch=Array.from({length:20},(_,i)=>ramp.connect(i%2));
 assert.equal(ramp.connect(0),null);
 assert.equal(ramp.connect(1),null);
 await Promise.all(batch.map(x=>once(x.ws,'open')));
 assert.deepEqual(fixtures.map(f=>f.hits()),[10,10]);
 const closed=batch.map(x=>once(x.ws,'close'));
 ramp.stop();
 await Promise.all(closed);
 assert.equal(ramp.snapshot().reserved,0);
});
