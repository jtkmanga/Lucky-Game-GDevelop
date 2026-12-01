import {EventEmitter, once} from 'node:events';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {test} from 'node:test';
import {staggered} from './heartbeat.mjs';
class FakeSocket extends EventEmitter{
 readyState=1;
 ping(data){this.emit('fixture-ping',data);}
}
test('no duplicate refresh; delayed reply survives one missed send slot; closed socket detached',{timeout:2000},async()=>{
 const ws=new FakeSocket(), seen=[];
 const heartbeat=staggered({groups:1,stepMs:90,refresh:c=>{seen.push(c);}});
 const keepalive=setTimeout(()=>{},1800);
 try{
  heartbeat.bind(ws,'seat-generation-a');
  const [one]=await once(ws,'fixture-ping');
  ws.emit('pong',Buffer.alloc(1));
  await sleep(110);
  assert.equal(heartbeat.counts().pings,1);
  ws.emit('pong',one);ws.emit('pong',one);
  await sleep(0);
  assert.deepEqual(seen,['seat-generation-a']);
  assert.equal(heartbeat.counts().ignored,2);
  const [two]=await once(ws,'fixture-ping');
  ws.emit('close');ws.emit('pong',two);
  await sleep(120);assert.equal(heartbeat.counts().pings,2);
  assert.equal(heartbeat.counts().refreshes,1);
 } finally {heartbeat.stop();clearTimeout(keepalive);}
});
test('no lease refresh without pong and next bounded attempt still pairs',{timeout:2000},async()=>{
 const ws=new FakeSocket(), seen=[];
 const heartbeat=staggered({groups:1,stepMs:48,refresh:c=>seen.push(c)});
 const keepalive=setTimeout(()=>{},1800);
 try{
   heartbeat.bind(ws,'seat-generation-b');
   const [old]=await once(ws,'fixture-ping');
   const [fresh]=await once(ws,'fixture-ping');
   assert.equal(heartbeat.counts().refreshes,0);
   ws.emit('pong',old);ws.emit('pong',fresh);
   await sleep(0);
   assert.deepEqual(seen,['seat-generation-b']);
 } finally {heartbeat.stop();clearTimeout(keepalive);}
});
