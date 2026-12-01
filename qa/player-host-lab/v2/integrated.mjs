import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {randomBytes} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {apply} from '../protocol.mjs';
import {rtcPair} from '../transport.mjs';
import {decode} from '../packed-receipt.mjs';
import {createRoom} from './host-authority.mjs';
import {openWire} from './secure-wire.mjs';
import {openRelayMeter} from './udp-meter.mjs';

const req=createRequire(import.meta.url);
const {RTCPeerConnection}=req(process.env.LUCKY_WERIFT_PATH??'werift');
const rules=req(resolve(process.env.LUCKY_RULES_PATH));
const tls={key:await readFile(process.env.LUCKY_LAB_TLS_KEY),cert:await readFile(process.env.LUCKY_LAB_TLS_CERT)};
const rawTurn=Number(process.env.LUCKY_LOCAL_TURN_PORT||0);
assert.ok(!rawTurn||(rawTurn>=55000&&rawTurn<56000&&/^[a-zA-Z0-9]+$/.test(process.env.LUCKY_LOCAL_TURN_USER)&&/^[a-zA-Z0-9]+$/.test(process.env.LUCKY_LOCAL_TURN_PASS)));
const profiles={
 clean:{base:0,jitter:0,dropEvery:0},mobileShaped:{base:24,jitter:32,dropEvery:67}
};
const all=['fixture-a','fixture-b','fixture-c','fixture-d'],tap={};
const q=(a,p)=>+a.toSorted((x,y)=>x-y)[Math.ceil(a.length*p)-1].toFixed(2);
const delta=(a,b)=>Object.fromEntries(Object.keys(a).map(k=>[k,a[k]-b[k]]));
async function until(peek,ms=5000){
 const end=performance.now()+ms;
 for(;;){const v=peek();if(v)return v;if(performance.now()>end)throw Error('WAIT_TIMEOUT');await sleep(5);}
}
async function sample(mode,profile){
 console.error('begin',mode,profile);
 let rngState=17;
 const rng=max=>{rngState=(Math.imul(rngState,1664525)+1013904223)>>>0;return Math.floor(rngState*max/2**32);};
 const room=await createRoom({rules,room:'free4-lab-v2',members:all,leaseMs:320,rng});
 const key=await crypto.subtle.importKey('jwk',room.publicKey,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 let relay=profile?await openRelayMeter(rawTurn,profiles[profile]):null;
 const start=tap[mode+'-'+profile]=[];
 const cfg={iceServers:relay?[{urls:'turn:127.0.0.1:'+relay.port+'?transport=udp',
  username:process.env.LUCKY_LOCAL_TURN_USER,credential:process.env.LUCKY_LOCAL_TURN_PASS}]:[],
  iceUseDefaultStunServer:false,iceUseIpv6:false,iceUseTcp:false,
  iceInterfaceAddresses:{udp4:'127.0.0.1'},iceAdditionalHostAddresses:['127.0.0.1'],
  iceTransportPolicy:relay?'relay':'all'};
 const claims=[],views=[], pairs=new Map();
 let seats=[0,1,2,3],host=0,ctrl,heartbeat=null,firstError,backlog=false,ws0,rtc0, relay0;
 let expeditedSeats=0,duplicatePacketsIgnored=0;
 const repairLimitMs=240;
 let rtcBodies=0,rtcPayloadBytes=0,signalBytes=0,missingRecovered=0,staleRejected=0, fallback=false;
 const transportFailures=[];
 const bytes={heartbeatExchangeMemoryProxy:0,heartbeatSamples:0,snapshotBytes:0};
 const ice=[];
 const send=(p,packet)=>{assert.ok(p.host.bufferedAmount<65536);p.host.send(Buffer.from(packet));rtcBodies++;rtcPayloadBytes+=packet.length;};
 function wrap(claim){return {claim,wire:randomBytes(24).toString('hex')};}
 function closePairs(){for(const p of pairs.values())p.close();pairs.clear();}
 async function bindAll(){
   console.error('bind',mode,profile,'host',host);
   const promises=seats.filter(i=>i!==host).map(async i=>{
     const p=await rtcPair(async s=>{signalBytes+=Buffer.byteLength(JSON.stringify(s));return s;},cfg,RTCPeerConnection);
     pairs.set(i,p);
     p.peer.addEventListener('message',async ({data})=>{
       try{
         const ev=await decode(room.ctx,data,key),old=views[i];
         if(ev.epoch<old.epoch||(ev.epoch===old.epoch&&ev.rev<=old.rev)){duplicatePacketsIgnored++;return;}
         views[i]=apply(rules,old,ev);
       }
       catch(e){firstError=e;}
     });
     const info=await p.stats();
     assert.equal(info.local,relay?'relay':'host');assert.equal(info.remote,relay?'relay':'host');
     ice.push(info.local);
   });
   const outcomes=await Promise.allSettled(promises);
   const fail=outcomes.find(x=>x.status==='rejected');if(fail)throw fail.reason;
 }
 function matching(rev){if(firstError)throw firstError;return seats.every(i=>views[i].rev===rev);}
 async function runTurn({withhold=false,omit=-1}={}){
   const before=await room.snapshot(),i=before.game.current,at=performance.now();
   assert.equal(before.host,host);
   const raw=await ctrl.run(i,{epoch:before.epoch,rev:before.rev},seats);
   const evt=await decode(room.ctx,raw,key);
   if(withhold)return raw;
   if(mode==='wss-control'||fallback){
     for(const i of seats)views[i]=apply(rules,views[i],evt);
   }else{
     views[host]=apply(rules,views[host],evt);
     for(const [i,p] of pairs)if(i!==omit)send(p,raw);
     const limit=performance.now()+repairLimitMs;
     while(!matching(evt.rev)&&performance.now()<limit)await sleep(5);
     const behind=seats.filter(x=>views[x].rev<evt.rev);
     await Promise.all(behind.map(async i=>{
       const data=await ctrl.repair(i,{epoch:evt.epoch,rev:evt.rev-1});
       const repaired=await decode(room.ctx,data,key);
       assert.equal(repaired.rev,evt.rev);
       if(views[i].rev<evt.rev)views[i]=apply(rules,views[i],repaired);
       expeditedSeats++;
       if(i===omit)missingRecovered++;
     }));
   }
   await until(()=>matching(evt.rev));
   const verified=await room.snapshot();
   for(const i of seats)assert.deepEqual(views[i],verified);
   return performance.now()-at;
 }
 try{
   for(const uid of all){const c=await room.join(uid);views.push(c.state);claims.push(wrap(c));}
   ctrl=await openWire({room,tls,claims,broadcast:mode==='wss-control'});
   await Promise.all(seats.map(x=>ctrl.add(x)));
   heartbeat=setInterval(()=>{
     if(backlog)return;backlog=true;
     Promise.all(seats.map(i=>room.heartbeat(claims[i].claim))).then(results=>{
       bytes.heartbeatSamples+=results.length;
       bytes.heartbeatExchangeMemoryProxy+=results.reduce((n,x)=>n+Buffer.byteLength(JSON.stringify(x)),0);
     }).catch(e=>{firstError=e;}).finally(()=>{backlog=false;});
   },60);
   if(mode!=='wss-control')await bindAll();
   relay?.shapeOn();await sleep(120);
   ws0=ctrl.counts();rtc0=rtcPayloadBytes;relay0=relay?.sample();
   const t0=performance.now(),cpu=process.cpuUsage(),r0=expeditedSeats;
   for(let t=0;t<16;t++)start.push(await runTurn());
   if(relay)await sleep(140);
   const interval={elapsedMs:performance.now()-t0,cpu:process.cpuUsage(cpu),rss:process.memoryUsage().rss};
   const steady={...interval,turns:start.length,p95Ms:q(start,.95),wss:delta(ctrl.counts(),ws0),rtcPayload:rtcPayloadBytes-rtc0,
     relayUdp:relay?delta(relay.sample(),relay0):null,expeditedSeats:expeditedSeats-r0};
   assert.equal(steady.wss.rollRequests,16);
   if(mode==='wss-control')return {mode,profile,steady};
   assert.equal(steady.rtcPayload,16*3*83);
   await runTurn({omit:1});
   // The authority accepts before the Host has fanned out the result.
   const delayed=await runTurn({withhold:true});
   const prior=await room.snapshot(),lastHost=claims[host].claim,started=performance.now();
   seats=seats.filter(x=>x!==host);
   closePairs();await ctrl.drop(host);
   assert.equal((await room.tick()).type,'active');
   const limit=performance.now()+1600;
   let moved;
   while(performance.now()<limit){
     if(firstError)throw firstError;
     moved=await room.tick();if(moved.type==='migrated')break;await sleep(12);
   }
   assert.equal(moved?.type,'migrated');
   const leaseMigrationMs=performance.now()-started;
   assert.equal(moved.state.rev,prior.rev);assert.equal(moved.state.epoch,prior.epoch+1);
   assert.equal(moved.state.host,1);
   host=moved.state.host;
   for(const i of seats){
     const read=await room.repair(claims[i].claim,{epoch:prior.epoch,rev:prior.rev-1});
     assert.deepEqual(read.snapshot,moved.state);
     bytes.snapshotBytes+=Buffer.byteLength(JSON.stringify(read.snapshot));
     views[i]=read.snapshot;
   }
   const oldPacket=await decode(room.ctx,delayed,key);
   for(const i of seats){assert.throws(()=>apply(rules,views[i],oldPacket),/SEQUENCE/);staleRejected++;}
   const returning=await room.join(lastHost.uid);
   await assert.rejects(()=>room.heartbeat(lastHost),/SESSION/);
   claims[returning.seat]=wrap(returning);views[returning.seat]=returning.state;
   await ctrl.add(returning.seat,claims[returning.seat]);
   seats=[0,1,2,3];
   // Restore play over the small authoritative WSS path immediately.
   // ICE retry runs beside it instead of blocking the room for multiple seconds.
   fallback=true;ctrl.setFallback(true);
   const firstFallback=await runTurn();
   const firstPlayableMs=performance.now()-started;
   const resumed=[firstFallback];
   const rebuild=(async()=>{
     for(let tries=0;tries<2;tries++){
       try{await bindAll();return true;}
       catch(e){
         transportFailures.push(e.message);closePairs();
         if(tries===0)await sleep(160);
       }
     }
     return false;
   })();
   for(let t=0;t<3;t++)resumed.push(await runTurn());
   const p2pRestored=await rebuild;
   const transportSettledMs=performance.now()-started;
   if(p2pRestored){fallback=false;ctrl.setFallback(false);}
   for(let t=0;t<4;t++)resumed.push(await runTurn());
   const end=await room.snapshot();
   assert.equal(end.host,1);assert.equal(end.rev,26);assert.equal(room.metrics.moves,26);
   assert.equal(room.metrics.writeAttempts,0);assert.equal(missingRecovered,1);
   if(profile==='mobileShaped')assert.ok(relay.sample().droppedUp+relay.sample().droppedDown>0);
   return {mode,profile,steady,signalBytes,ice,bodyBytes:83,bytes,missingRecovered,staleRejected,transportFailures,duplicatePacketsIgnored,expeditedSeats,repairLimitMs,fallback,
     migration:{leaseMigrationMs,firstPlayableMs,transportSettledMs,p2pRestored,heldRevision:prior.rev,resumedRevision:end.rev,epoch:end.epoch,host:end.host,allSeats:seats.length,resumedP95Ms:q(resumed,.95)},
     totals:{wire:ctrl.counts(),rtcBodies,rtcPayloadBytes,relayUdp:relay?.sample()??null,room:room.metrics}};

 }finally{
   clearInterval(heartbeat);closePairs();
   if(ctrl)await ctrl.close();
   relay?.close();
 }
}

const rows=[];
rows.push(await sample('wss-control',null));
rows.push(await sample('hybrid-direct',null));
if(rawTurn){
 rows.push(await sample('hybrid-relay','clean'));
 rows.push(await sample('hybrid-relay','mobileShaped'));
}
console.log(JSON.stringify({experiment:'isolated local WSS + actual WebRTC; no handset, provider or public traffic',rows}));
