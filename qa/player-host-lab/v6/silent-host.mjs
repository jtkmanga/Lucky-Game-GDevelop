// Signal-level defensive QA for stalled local mobile-like clients. This is not
// a carrier trace, actual RF loss, a hostile network test, or a hosted load run.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {randomBytes} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {createRoom} from '../v2/host-authority.mjs';
import {openWire} from '../v2/secure-wire.mjs';
import {staggered} from '../v5/heartbeat.mjs';
import {decode} from '../packed-receipt.mjs';
const require=createRequire(import.meta.url),rules=require(process.env.LUCKY_RULES_PATH);
const tls={key:await readFile(process.env.LUCKY_LAB_TLS_KEY),cert:await readFile(process.env.LUCKY_LAB_TLS_CERT)};
const members=['qa-a','qa-b','qa-c','qa-d'], seats=[0,1,2,3];
const leaseMs=750, groups=4, stepMs=40;
const clock=()=>performance.now();
const ms=n=>+n.toFixed(2);
async function waitFor(test,ms=2500){
 const from=clock();
 do{const result=await test();if(result)return result;await sleep(7);}while(clock()-from<ms);
 throw Error('SILENT_HOST_TIMEOUT');
}
const room=await createRoom({rules,room:'lab-silent-v6',members,leaseMs});
let pulseError;
const claims=[];
for(const member of members)claims.push({claim:await room.join(member),wire:randomBytes(24).toString('hex')});
const before=await room.snapshot();
const wire=await openWire({room,tls,claims,heartbeat:({refresh})=>staggered({groups,stepMs,refresh,onError:e=>{pulseError=e;}})});
try{
 for(const i of seats)await wire.add(i);
 await waitFor(()=>wire.heartbeatCounts().refreshes>=8);
 const transient=[];
 for(const dwell of [110,205,140]){
  const h=wire.heartbeatCounts().refreshes;
  wire.setClientStalledForLab(0,true);await sleep(dwell);
  assert.equal((await room.tick()).type,'active');
  wire.setClientStalledForLab(0,false);
  await waitFor(()=>wire.heartbeatCounts().refreshes>=h+7);
  assert.equal((await room.tick()).type,'active');transient.push(dwell);
 }
 const started=clock();
 wire.setClientStalledForLab(0,true);
 const migrated=await waitFor(async()=>{
  const r=await room.tick();
  assert.equal(wire.activeCountForLab(),4);
  return r.type==='migrated'&&r;
 });
 const migratedMs=ms(clock()-started);
 assert.equal(migrated.state.rev,before.rev);
 assert.equal(migrated.state.epoch,before.epoch+1);
 assert.equal(migrated.state.host,1);
 wire.setClientStalledForLab(0,false);
 const snapshot=await wire.repair(0,before,{snapshot:true});assert.deepEqual(snapshot,migrated.state);
 await assert.rejects(()=>wire.run(0,before,[0]),/FENCE/); // old view rejected after valid reconnect
 await waitFor(()=>wire.heartbeatCounts().refreshes>=24);
 wire.setFallback(true); // all four seats are using WSS during the transition
 const signed=await wire.run(0,snapshot,seats);
 const key=await crypto.subtle.importKey('jwk',room.publicKey,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 const event=await decode(room.ctx,signed,key);
 const now=await room.snapshot();
 assert.equal(event.rev,1);assert.equal(event.epoch,2);assert.equal(now.host,1);
 assert.equal(room.metrics.migrations,1);assert.equal(room.metrics.writeAttempts,0);
 assert.ifError(pulseError);
 console.log(JSON.stringify({scope:'localhost TLS client stalled without close frame; not carrier/hosted test',
   leaseMs,heartbeatCycleMs:groups*stepMs,shortStallsMs:transient,shortFalseMigrations:0,socketsAtMigration:4,
   migratedMs,firstSignedTurnAfterStallMs:ms(clock()-started),epoch:now.epoch,revision:now.rev,heartbeat:wire.heartbeatCounts()}));
}finally{await wire.close();}
