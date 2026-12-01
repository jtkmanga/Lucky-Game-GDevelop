// Local application-stall regression: the transport answers native pings
// even while the fixture's game handler does no work.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {randomBytes} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {createRoom} from '../v2/host-authority.mjs';
import {openWire} from '../v2/secure-wire.mjs';
import {staggered} from '../v5/heartbeat.mjs';
import {decode} from '../packed-receipt.mjs';
import {apply} from '../protocol.mjs';
const require=createRequire(import.meta.url), rules=require(process.env.LUCKY_RULES_PATH);
const tls={key:await readFile(process.env.LUCKY_LAB_TLS_KEY),cert:await readFile(process.env.LUCKY_LAB_TLS_CERT)};
const members=['fa','fb','fc','fd'], seats=[0,1,2,3], progressMs=420;
const ms=n=>+n.toFixed(2);
async function until(test,max=2200){
 const from=performance.now();
 do{const result=await test();if(result)return result;await sleep(12);}while(performance.now()-from<max);
 throw Error('FIXTURE_TIMEOUT');
}
const rows=[];
for(const separate of [false,true]){
 const room=await createRoom({rules,room:separate?'lab-app-only':'lab-old-pong',members,leaseMs:670,progressLeaseMs:separate?progressMs:0,rng:x=>x===6?2:17});
 const key=await crypto.subtle.importKey('jwk',room.publicKey,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 const claims=[];
 for(const uid of members)claims.push({claim:await room.join(uid),wire:randomBytes(24).toString('hex')});
 let err;
 const wire=await openWire({room,tls,claims,appProgress:separate,heartbeat:({refresh})=>staggered({groups:4,stepMs:35,refresh,onError:e=>{err=e;}})});
 let timer;
 try{
  for(const s of seats)await wire.add(s);
  if(separate){
    timer=setInterval(()=>wire.probeForLab(0,1),50);
    await until(()=>wire.counts().probesAcked>=3);
  }
  await until(()=>wire.heartbeatCounts().refreshes>=8);
  const first=await room.snapshot(), packet=await wire.run(0,first,seats);
  const stable=await room.snapshot();
  assert.equal(stable.rev,1);
  const p0=wire.heartbeatCounts().refreshes, start=performance.now();
  if(separate)wire.appCallbackForLab(0,false);
  // Host game does not forward the committed turn; another seat uses WSS repair.
  const repaired=await wire.repair(2,first);
  assert.ok(repaired.equals(packet));
  assert.deepEqual(apply(rules,first,await decode(room.ctx,repaired,key)),stable);
  const repairedMs=ms(performance.now()-start);
  let moved, migrationMs, playableMs;
  if(separate){
   moved=await until(async()=>{const r=await room.tick();return r.type==='migrated'&&r;});
   migrationMs=ms(performance.now()-start);
   assert.equal(moved.state.host,1);assert.equal(moved.state.epoch,2);assert.equal(moved.state.rev,1);
   clearInterval(timer);
   timer=setInterval(()=>wire.probeForLab(1,2),50);
   // Existing sockets remain open. Old host returns through the authoritative snapshot.
   assert.equal(wire.activeCountForLab(),4);
   wire.appCallbackForLab(0,true);
   const v=await wire.repair(0,stable,{snapshot:true});
   assert.deepEqual(v,moved.state);
   wire.setFallback(true);
   const next=await wire.run(1,v,seats);
   const e=await decode(room.ctx,next,key);
   assert.deepEqual(apply(rules,v,e),await room.snapshot());
   assert.equal(e.epoch,2);assert.equal(e.rev,2);
   playableMs=ms(performance.now()-start);
   const accepted=wire.counts().probesAcked;
   await until(()=>wire.counts().probesAcked>accepted); // new host refreshes game progress
   assert.equal((await room.tick()).type,'active');
   assert.equal(room.metrics.migrations,1);
  }else{
   await sleep(810);
   assert.equal((await room.tick()).type,'active');
   assert.equal((await room.snapshot()).host,0);
   assert.equal(room.metrics.migrations,0);
  }
  assert.equal(wire.activeCountForLab(),4);
  assert.ok(wire.heartbeatCounts().refreshes>p0);assert.ifError(err);
  rows.push({mode:separate?'separate-app-progress':'transport-only',transportPongRefreshDuringWindow:wire.heartbeatCounts().refreshes-p0,
   repairedMs,migrationMs:migrationMs??null,playableMs:playableMs??null,sockets:4,finalHost:(await room.snapshot()).host,
   rev:(await room.snapshot()).rev,observedMs:ms(performance.now()-start),probesSent:wire.counts().probesSent,appAcked:wire.counts().probesAcked});
 }finally{clearInterval(timer);await wire.close();}
}
console.log(JSON.stringify({scope:'TLS loopback; application callback suppressed; no browser, public traffic or PostgreSQL',progressMs,rows}));
