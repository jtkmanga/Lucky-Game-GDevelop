// Bounded TLS loopback only. Tests local game recovery, not network flood or hosted traffic.
import assert from 'node:assert/strict';
import https from 'node:https';
import {randomBytes,createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {monitorEventLoopDelay} from 'node:perf_hooks';
import {setTimeout as wait} from 'node:timers/promises';
import {createRoom} from '../v2/host-authority.mjs';
import {staggered} from '../v5/heartbeat.mjs';
import {apply} from '../protocol.mjs';
import {decode} from '../packed-receipt.mjs';
const require=createRequire(import.meta.url);
const {WebSocketServer,WebSocket}=require(process.env.LUCKY_WS_PATH??'ws');
const rules=require(process.env.LUCKY_RULES_PATH);
const count=Number(process.argv[2]??25);
assert.ok([25,100,250].includes(count));
const compact=process.argv[3]==='compact';
assert.ok(!process.argv[3]||compact);
const digest=x=>createHash('sha256').update(JSON.stringify([x.deadline,x.game])).digest().subarray(0,16);
const hostLossShare=0.8;
const lossCount=count*hostLossShare, localLeaseMs=1050, tickMs=20;
const ms=x=>+x.toFixed(2);
function pct(a,p){a.sort((x,y)=>x-y);return ms(a[Math.ceil(p*a.length)-1]);}
const tls={key:await readFile(process.env.LUCKY_LAB_TLS_KEY),cert:await readFile(process.env.LUCKY_LAB_TLS_CERT)};
const server=https.createServer(tls,(_q,r)=>r.writeHead(404).end());
server.on('error',()=>{});
const hub=new WebSocketServer({noServer:true,perMessageDeflate:false,maxPayload:25});
const tickets=new Map(), rooms=[], all=new Set();
let fatal;
const pulse=staggered({groups:8,stepMs:30,refresh:(item)=>item.fx.auth.heartbeat(item.claim),onError:e=>{fatal=e;}});
const counters={sentRolls:0,rollRequests:0,snapshots:0,signedBytes:0,snapshotBytes:0,compactMigrations:0,compactBytes:0,rejected:0};
function response(c){
 return new Promise((resolve,reject)=>{
   const done=(e,v)=>{clearTimeout(t);c.off('message',data);c.off('close',close);e?reject(e):resolve(v);};
   const close=()=>done(Error('LAB_CLIENT_CLOSED'));
   const data=(b,isBinary)=>{
    if(isBinary)return done(null,b);
    try{const j=JSON.parse(b);j.error?done(Error(j.error)):done(null,j.state??j.migration);}catch(e){done(e);}
   };
   const t=setTimeout(()=>done(Error('LAB_TIMEOUT')),4000);
   c.once('close',close);c.once('message',data);
 });
}
const request=(c,b)=>{const p=response(c);c.send(b,{binary:true});return p;};
const snapshot=c=>request(c,Buffer.from([1]));
async function recover(f,seat){
 const old=f.views[seat];
 if(!compact)return snapshot(f.clients[seat]);
 const b=Buffer.alloc(25);b[0]=2;b.writeUInt32BE(old.epoch,1);b.writeUInt32BE(old.rev,5);digest(old).copy(b,9);
 const changed=await request(f.clients[seat],b);
 if(changed.game)return changed; // No delta from another revision or differing state.
 assert.equal(changed.room,old.room);assert.equal(changed.rev,old.rev);assert.equal(changed.epoch,old.epoch+1);
 return {...old,epoch:changed.epoch,host:changed.host};
}
async function resolveRoll(fx,from,recipients){
 const b=Buffer.alloc(9);b.writeUInt32BE(from.epoch,1);b.writeUInt32BE(from.rev,5);
 const actor=from.game.current;
 assert.ok(recipients.includes(actor));
 const pending=recipients.map(seat=>seat===actor?request(fx.clients[actor],b):response(fx.clients[seat]));
 const packet=await Promise.all(pending);
 assert.ok(packet.every(p=>p.equals(packet[0])));
 const e=await decode(fx.auth.ctx,packet[0],fx.key);
 for(const seat of recipients)fx.views[seat]=apply(rules,fx.views[seat],e);
 const serverState=await fx.auth.snapshot();
 assert.ok(recipients.every(s=>fx.views[s].rev===serverState.rev&&fx.views[s].room===fx.id));
 for(const seat of recipients)assert.deepEqual(fx.views[seat],serverState);
 return serverState;
}
server.on('upgrade',(r,s,h)=>{
 const ticket=r.headers.authorization?.match(/^Bearer ([a-f0-9]{48})$/)?.[1], item=tickets.get(ticket);
 if(r.url!=='/qa-local'||!item)return s.destroy();
 tickets.delete(ticket);
 hub.handleUpgrade(r,s,h,ws=>{
   const {fx,seat,claim}=item;fx.sockets.set(seat,ws);
   ws.on('error',()=>{});ws.on('close',()=>fx.sockets.delete(seat));pulse.bind(ws,item);
   let busy=false;
   ws.on('message',async (b,bin)=>{
    if(busy||!bin||!(b.length===9&&b[0]===0||b.length===1&&b[0]===1||compact&&b.length===25&&b[0]===2))return ws.close(1008,'LAB_SCOPE');
    busy=true;
    try{
     if(b[0]===1||b[0]===2){
       // Epoch zero requests a full WSS snapshot through the existing seat-bound repair path.
       const {snapshot}=await fx.auth.repair(claim,{epoch:0,rev:0});
       if(b[0]===2&&b.readUInt32BE(1)+1===snapshot.epoch&&b.readUInt32BE(5)===snapshot.rev&&digest(snapshot).equals(b.subarray(9))){
         const {room,epoch,rev,host}=snapshot;
         const frame=JSON.stringify({migration:{room,epoch,rev,host}});
         counters.compactMigrations++;counters.compactBytes+=Buffer.byteLength(frame);ws.send(frame);return;
       }
       const frame=JSON.stringify({state:snapshot});
       counters.snapshots++;counters.snapshotBytes+=Buffer.byteLength(frame);ws.send(frame);return;
     }
     const packet=await fx.auth.roll(claim,{epoch:b.readUInt32BE(1),rev:b.readUInt32BE(5)});
     counters.rollRequests++;
     for(const [s,peer] of fx.sockets)if(fx.route.includes(s)&&peer.readyState===1){
       peer.send(packet,{binary:true});counters.sentRolls++;counters.signedBytes+=packet.length;
     }
    }catch(e){counters.rejected++;ws.send(JSON.stringify({error:e.message}));}finally{busy=false;}
   });
 });
});
async function bounded(items,width,fn){
 let next=0;const results=await Promise.allSettled(Array.from({length:Math.min(width,items.length)},async()=>{
   while(next<items.length){const i=next++;await fn(items[i],i);}
 }));
 const err=results.find(x=>x.status==='rejected');if(err)throw err.reason;
}
async function until(fn, time=5000){
 const end=performance.now()+time;
 do{if(fatal)throw fatal;if(fn())return;await wait(12);}while(performance.now()<end);
 throw Error('LAB_WAIT');
}
server.listen(0,'127.0.0.1');
await once(server,'listening');
try{
 await bounded(Array.from({length:count}),16,async (_,n)=>{
  const id='storm-room-'+n, members=Array.from({length:4},(_,s)=>id+'-seat-'+s);
  const auth=await createRoom({rules,room:id,members,leaseMs:localLeaseMs,rng:m=>m===6?2:17});
  const key=await crypto.subtle.importKey('jwk',auth.publicKey,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  const fx=rooms[n]={id,auth,key,sockets:new Map(),clients:[],views:[],initial:[],route:[0,1,2,3]};
  for(let seat=0;seat<4;seat++){
   const claim=await auth.join(members[seat]),ticket=randomBytes(24).toString('hex');
   tickets.set(ticket,{fx,claim,seat});fx.views[seat]=claim.state;fx.initial[seat]=claim.state;
   const c=new WebSocket('wss://127.0.0.1:'+server.address().port+'/qa-local',
    {ca:tls.cert,headers:{authorization:'Bearer '+ticket},perMessageDeflate:false,handshakeTimeout:4000});
   all.add(c);c.on('error',()=>{});fx.clients[seat]=c;await once(c,'open');
  }
 });
 assert.equal(hub.clients.size,4*count);
 await until(()=>pulse.counts().refreshes>=4*count);
 await bounded(rooms,24,async f=>{const a=await resolveRoll(f,f.views[0],[0,1,2,3]);assert.equal(a.game.current,1);});
 const before={...counters}, prePulse=pulse.counts();
 const storm=rooms.slice(0,lossCount), healthy=rooms.slice(lossCount);
 const mem0=process.memoryUsage().rss, cpu=process.cpuUsage();
 const eventLoop=monitorEventLoopDelay({resolution:10});eventLoop.enable();
 const from=performance.now();
 for(const room of storm){room.clients[0].pause();room.route=[1,2,3];}
 const finishes=[], moves=[];
 let deliberatelyUnmatched=0;
 let eligible=storm.slice(), activeOps=[];
 for(;eligible.length;){
  assert.ok(performance.now()-from<8000);
  const moved=[],next=[];
  // Bounded room checks; no parallel tick handlers for the same room.
  await bounded(eligible,32,async f=>{
   const r=await f.auth.tick();
   if(r.type==='migrated'){assert.equal(r.state.epoch,2);assert.equal(r.state.host,1);assert.equal(r.state.rev,1);moved.push(f);moves.push(performance.now()-from);}
   else{assert.equal(r.type,'active');next.push(f);}
  });
  activeOps.push(...moved);
  eligible=next;
  if(eligible.length)await wait(tickMs);
 }
 assert.equal(hub.clients.size,4*count);
 await bounded(activeOps,24,async f=>{
  for(const s of f.route){
    if(compact&&s===3&&Number(f.id.slice('storm-room-'.length))%10===0){
     // Simulate a lost receipt or a stale deadline without changing authority state.
     f.views[s]=Number(f.id.slice('storm-room-'.length))%20===0?f.initial[s]:{...f.views[s],deadline:f.views[s].deadline+1};deliberatelyUnmatched++;
    }
    f.views[s]=await recover(f,s);assert.equal(f.views[s].rev,1);assert.equal(f.views[s].room,f.id);
   }
  const a=await resolveRoll(f,f.views[1],[1,2,3]);assert.equal(a.rev,2);assert.equal(a.epoch,2);assert.equal(a.host,1);
  finishes.push(performance.now()-from);
 });
 await bounded(healthy,24,async f=>{
  const state=await f.auth.snapshot();assert.equal(state.epoch,1);assert.equal(f.auth.metrics.migrations,0);
  const a=await resolveRoll(f,state,[0,1,2,3]);assert.equal(a.rev,2);assert.equal(a.host,0);
 });
 await bounded(storm,24,async f=>{
   f.clients[0].resume();
   const state=await snapshot(f.clients[0]);assert.equal(state.epoch,2);assert.equal(state.rev,2);assert.equal(state.host,1);
   assert.equal(f.auth.metrics.migrations,1);assert.equal(f.auth.metrics.writeAttempts,0);
 });
 const elapsed=performance.now()-from,m=process.cpuUsage(cpu);
 eventLoop.disable();
 assert.equal(moves.length,lossCount);assert.equal(finishes.length,lossCount);
 assert.equal(counters.rollRequests-before.rollRequests,count);assert.equal(counters.snapshots-before.snapshots,compact?lossCount+deliberatelyUnmatched:lossCount*4);
 assert.equal(counters.compactMigrations-before.compactMigrations,compact?3*lossCount-deliberatelyUnmatched:0);
 assert.equal(counters.rejected,0);assert.ifError(fatal);
 const heartbeatDelta=Object.fromEntries(Object.entries(pulse.counts()).map(([k,v])=>[k,v-prePulse[k]]));
 console.log(JSON.stringify({mode:compact?'compact':'snapshot',rooms:count,sockets:hub.clients.size,affected:lossCount,unaffected:healthy.length,
   migrations:moves.length,completedAfterSwap:finishes.length,localLeaseMs,tickMs,heartbeatCycleMs:240,
   migrationP95Ms:pct(moves,.95),migrationP99Ms:pct(moves,.99),playableP95Ms:pct(finishes,.95),playableP99Ms:pct(finishes,.99),
   elapsedMs:ms(elapsed),eventLoopP99Ms:ms(eventLoop.percentile(99)/1e6),cpuMs:ms((m.user+m.system)/1000),
   rssStartMB:ms(mem0/1e6),rssEndMB:ms(process.memoryUsage().rss/1e6), heartbeatDelta,
   migrationFrames:{snapshots:counters.snapshots-before.snapshots,compact:counters.compactMigrations-before.compactMigrations},
   sampledAppBytes:{compact:counters.compactBytes-before.compactBytes,signed:counters.signedBytes-before.signedBytes,snapshots:counters.snapshotBytes-before.snapshotBytes,ping:heartbeatDelta.pings*8},
   fallbackRollFrames:counters.sentRolls-before.sentRolls}));
}finally{pulse.stop();for(const c of all)c.terminate();for(const s of hub.clients)s.terminate();await new Promise(r=>server.close(r));}
