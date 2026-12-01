// Integrated loopback QA only; no external ICE, STUN, or Railway traffic.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {compact,digest} from '../v9/common.mjs';
import {decode} from '../packed-receipt.mjs';
import {apply} from '../protocol.mjs';
import {rtcPair} from '../transport.mjs';

const require=createRequire(import.meta.url),rules=require(process.env.LUCKY_RULES_PATH);
const {WebSocket}=require(process.env.LUCKY_WS_PATH??'ws');
const {RTCPeerConnection}=require(process.env.LUCKY_WERIFT_PATH??'werift');
const config={iceServers:[],iceUseDefaultStunServer:false,iceUseIpv6:false,iceUseTcp:false,
 iceInterfaceAddresses:{udp4:'127.0.0.1'},iceAdditionalHostAddresses:['127.0.0.1']};
const ca=await readFile(process.env.LUCKY_LAB_TLS_CERT);
const child=fork(new URL('../v9/server.mjs',import.meta.url),['--one-room','--sparse'],{execArgv:['--expose-gc']});
const requests=new Map(),clients=[],views=[],pairs=new Map(),moves=[],iceSamples=[];
let seq=0,oldHostGameOn=true,dcError,key,ctx,host=0,wssRepairs=0;
child.on('message',m=>{
 if(m.kind==='migration')moves.push(m);
 if(m.kind==='reply'){const cb=requests.get(m.id);requests.delete(m.id);if(cb)m.error?cb.reject(Error(m.error)):cb.resolve(m.value);}
});
const ask=action=>new Promise((resolve,reject)=>{
 const id=++seq;requests.set(id,{resolve,reject});child.send({action,id});
});
const seats=[0,1,2,3], ms=x=>+x.toFixed(2);
const header=(op,v)=>{const b=Buffer.alloc(9);b[0]=op;b.writeUInt32BE(v.epoch,1);b.writeUInt32BE(v.rev,5);return b;};
const probe=(b,bin)=>bin&&b.length===9&&b[0]===81;
function wsRequest(seat,b){
 const ws=clients[seat];
 return new Promise((res,rej)=>{
  const done=(e,v)=>{clearTimeout(timer);ws.off('message',message);ws.off('close',closed);e?rej(e):res(v);};
  const closed=()=>done(Error('CONTROL_CLOSED'));
  const message=(r,bin)=>{
   if(probe(r,bin))return;
   try{const v=bin?r:JSON.parse(r);done(v.error?Error(v.error):null,v);}catch(e){done(e);}
  };
  const timer=setTimeout(()=>done(Error('CONTROL_TIMEOUT')),2500);
  ws.on('message',message);ws.once('close',closed);ws.send(b,{binary:true});
 });
}
async function until(fn,ms=2800){
 const end=performance.now()+ms;
 do {if(dcError)throw dcError;const v=await fn();if(v)return v;await sleep(4);}while(performance.now()<end);
 throw Error('QA_WAIT');
}
async function accept(seat,packet){views[seat]=apply(rules,views[seat],await decode(ctx,packet,key));}
async function recover(seat,old){
 const frame=await wsRequest(seat,Buffer.concat([header(82,old),digest(old)]));
 views[seat]=compact(old,frame);return frame.game?'snapshot':'compact';
}
async function repairMissing(seat,state,packet){
 const b=await wsRequest(seat,header(84,state));assert.ok(b.equals(packet));await accept(seat,b);wssRepairs++;
}
function closeRTC(){for(const peer of pairs.values())peer.close();pairs.clear();}
async function bindRTC(currentHost){
 const outcomes=await Promise.allSettled(seats.filter(s=>s!==currentHost).map(async seat=>{
  const p=await rtcPair(async desc=>desc,config,RTCPeerConnection);pairs.set(seat,p);
  const selected=await p.stats();assert.equal(selected.local,'host');assert.equal(selected.remote,'host');
  p.peer.addEventListener('message',async({data})=>{try{await accept(seat,data);}catch(e){dcError=e;}});
  return selected.local;
 }));
 const broken=outcomes.find(r=>r.status==='rejected');if(broken)throw broken.reason;
 iceSamples.push(outcomes.map(x=>x.value));
}
async function runP2P(rollBase,omit=-1){
 const packet=await wsRequest(rollBase.game.current,header(83,rollBase));
 await accept(host,packet);
 for(const [s,p] of pairs)if(s!==omit)p.host.send(Buffer.from(packet));
 await until(()=>seats.filter(s=>s!==omit).every(s=>views[s].rev===rollBase.rev+1));
 for(const seat of seats)if(seat!==omit)assert.deepEqual(views[seat],views[host]);
 return packet;
}
try{
 const [{port,kind}]=await once(child,'message');assert.equal(kind,'ready');
 const [r]=await ask('prepare');ctx=r.ctx;
 key=await crypto.subtle.importKey('jwk',r.key,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 for(const s of seats){
  views[s]=r.state;
  const ws=new WebSocket('wss://127.0.0.1:'+port+'/loopback-qa',{ca,headers:{authorization:r.users[s]},followRedirects:false,
    handshakeTimeout:2500,perMessageDeflate:false});
  clients[s]=ws;ws.on('error',()=>{});
  ws.on('message',(b,bin)=>{if(probe(b,bin)&&(s!==0||oldHostGameOn))ws.send(b,{binary:true});});
  await once(ws,'open');
 }
 await ask('start');
 await bindRTC(0);
 await until(async()=> (await ask('sample')).metrics.appAcks>=2);
 await runP2P(views[0]); // rev 1: delivered to every peer.
 const one=views[0], second=await runP2P(one,3);
 assert.equal(views[3].rev,one.rev);
 await repairMissing(3,one,second); // rev 2: selective repair leaves other RTC routes intact.
 assert.ok(views.every(v=>v.rev===2));
 const before=await ask('sample'), prior=views[0];
 const third=await runP2P(prior,3); // rev 3: keep seat 3 stale for full snapshot check.
 assert.equal(views[3].rev,2);
 oldHostGameOn=false;const faultAt=performance.now();closeRTC();
 await until(()=>moves.length===1);
 const switchMs=ms(performance.now()-faultAt);
 const moved=moves[0];host=moved.host;
 assert.equal(host,1);assert.equal(moved.epoch,2);assert.equal(moved.rev,3);
 const modes=await Promise.all([1,2,3].map(s=>recover(s,views[s])));
 assert.deepEqual(modes,['compact','compact','snapshot']);
 const a=views[1];
 assert.ok(views.slice(1).every(v=>v.rev===3&&v.epoch===2));
 const fourth=await wsRequest(a.game.current,header(83,a));
 for(const s of [1,2,3]){
  if(s===a.game.current)await accept(s,fourth);
  else await repairMissing(s,a,fourth);
 }
 const playableMs=ms(performance.now()-faultAt);
 assert.throws(()=>apply(rules,views[2],JSON.parse(JSON.stringify({room:a.room,epoch:1,rev:3}))),/SEQUENCE/);
 assert.equal((await decode(ctx,third,key)).epoch,1);
 oldHostGameOn=true;
 assert.equal(await recover(0,views[0]),'snapshot');
 assert.deepEqual(views[0],views[1]);
 const rebound=performance.now();await bindRTC(host);const rtcRebindMs=ms(performance.now()-rebound);
 await runP2P(views[host]); // rev 5: delivered by new host to all three peers.
 const final=await ask('sample');assert.equal(final.sockets,4);assert.equal(final.metrics.migrations,1);
 assert.equal(final.metrics.compactReplies,2);assert.equal(final.metrics.snapshots,2);
 assert.ok(final.transport.refreshes>before.transport.refreshes);
 assert.equal(wssRepairs,3);
 assert.ok(views.every(v=>v.host===1&&v.epoch===2&&v.rev===5&&JSON.stringify(v)===JSON.stringify(views[host])));
 console.log(JSON.stringify({scope:'split process, local TLS WSS and actual WebRTC host candidates, four seats',rolls:5,
  switchMs,playableMs,rtcRebindMs,finalRevision:5,epoch:2,iceSamples,wssRepairs,
  compactResponses:2,fullSnapshots:2,repairDownBytes:final.metrics.repairDownBytes,
  probes:final.metrics.appChallenges,appAcks:final.metrics.appAcks,nativePongs:final.transport.pongs}));
}finally{
 closeRTC();for(const c of clients)c.terminate();
 child.send({action:'stop'},()=>{});
 if(child.exitCode===null){const k=setTimeout(()=>child.kill('SIGTERM'),1500);await once(child,'exit');clearTimeout(k);}
}
