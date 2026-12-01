import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {createRoom} from '../v2/host-authority.mjs';
import {decode} from '../packed-receipt.mjs';
const rules=createRequire(import.meta.url)(process.env.LUCKY_RULES_PATH);
const users=['a','b','c','d'], origin=Date.now();
async function fixture(options={}){
 let t=0;
 const room=await createRoom({rules,room:'mobile-wss-lab',members:users,leaseMs:6500,progressLeaseMs:5200,
  mono:()=>t,now:()=>origin+t,rng:n=>n===6?2:17,...options});
 const claims=await Promise.all(users.map(u=>room.join(u)));
 return {room,claims,when(v){t=v;},async hb(...s){for(const i of s)await room.heartbeat(claims[i]);}};
}
test('host app stall of 1–3 seconds does not force repeated epoch changes',async()=>{
 const f=await fixture({allowWssQuorum:true});
 for(const ms of [1000,2400,4300]){
  f.when(ms);await f.hb(0,1,2,3);
  assert.equal((await f.room.tick()).type,'active');
 }
 assert.equal((await f.room.snapshot()).epoch,1);
});
test('transport quorum can complete signed turn while old P2P host is absent',async()=>{
 const f=await fixture({allowWssQuorum:true});
 const s=await f.room.snapshot();
 await f.room.roll(f.claims[0],{epoch:s.epoch,rev:s.rev});
 f.when(6501);await f.hb(1,2,3);
 const b=await f.room.roll(f.claims[1],{epoch:1,rev:1});
 const k=await crypto.subtle.importKey('jwk',f.room.publicKey,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 assert.equal((await decode(f.room.ctx,b,k)).rev,2);
 const t=await f.room.tick();assert.equal(t.type,'migrated');assert.equal(t.state.epoch,2);assert.equal(t.state.rev,2);
});
test('without a transport quorum fallback still pauses, not accepting an isolated seat',async()=>{
 const f=await fixture({allowWssQuorum:true});
 f.when(6600);await f.hb(0,1);
 assert.equal((await f.room.tick()).type,'paused');
 await assert.rejects(()=>f.room.roll(f.claims[0],{epoch:1,rev:0}),/LEASE/);
});
test('unconfigured rooms retain the previous behavior',async()=>{
 const f=await fixture();
 await f.room.roll(f.claims[0],{epoch:1,rev:0});
 f.when(6501);await f.hb(1,2,3);
 await assert.rejects(()=>f.room.roll(f.claims[1],{epoch:1,rev:1}),/LEASE/);
});
test('routing-only migration does not invalidate same turn on WSS; concurrent retry cannot commit twice',async()=>{
 const f=await fixture({allowWssQuorum:true});
 await f.room.roll(f.claims[0],{epoch:1,rev:0});
 f.when(5201);await f.hb(0,1,2,3);
 const moved=await f.room.tick();assert.equal(moved.type,'migrated');assert.equal(moved.state.rev,1);
 const run=()=>f.room.roll(f.claims[1],{epoch:1,rev:1},{wssRouteEpoch:true,includeState:true});
 const outcomes=await Promise.allSettled([run(),run()]);
 const only=outcomes.filter(x=>x.status==='fulfilled');
 assert.equal(only.length,1);
 assert.match(outcomes.find(x=>x.status==='rejected').reason.message,/FENCE/);
 const {packet,state}=only[0].value;
 const key=await crypto.subtle.importKey('jwk',f.room.publicKey,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 const ev=await decode(f.room.ctx,packet,key);
 assert.deepEqual([ev.epoch,ev.rev,ev.actor],[2,2,1]);assert.deepEqual([state.epoch,state.rev],[2,2]);
 assert.equal((await f.room.snapshot()).rev,2);
});
test('revisions and roles remain enforced in WSS route tolerance',async()=>{
 const f=await fixture({allowWssQuorum:true});
 f.when(5201);await f.hb(0,1,2,3);
 assert.equal((await f.room.tick()).type,'migrated');
 await assert.rejects(()=>f.room.roll(f.claims[1],{epoch:1,rev:0},{wssRouteEpoch:true}),/ACTOR/);
 await assert.rejects(()=>f.room.roll(f.claims[0],{epoch:3,rev:0},{wssRouteEpoch:true}),/FENCE/);
});
