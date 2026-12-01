// Positive control for the real QA signaling server. Loopback only: no STUN/TURN,
// hosted services, test-account tokens, or production state.
import assert from 'node:assert/strict';
import https from 'node:https';
import {createRequire} from 'node:module';
import {setTimeout as sleep} from 'node:timers/promises';
import {boot} from './server.mjs';
import {trickle,candidateType} from './trickle.mjs';
import {pairGeneration} from './signal-scope.mjs';
import {decode} from '../packed-receipt.mjs';
import {apply} from '../protocol.mjs';

const req=createRequire(import.meta.url),rules=req(process.env.LUCKY_RULES_PATH);
const {WebSocket}=req(process.env.LUCKY_WS_PATH??'ws');
const {RTCPeerConnection}=req(process.env.LUCKY_WERIFT_PATH??'werift');
const opt={iceServers:[],iceUseDefaultStunServer:false,iceUseTcp:false,iceUseIpv6:false,
 iceInterfaceAddresses:{udp4:'127.0.0.1'},iceAdditionalHostAddresses:['127.0.0.1']};
const lab=await boot({operator:true});
const started=performance.now(),seats=[],pcs=[],trace=[0,1].map(()=>({local:0,acked:0,applied:0}));
let nativelyReceived=null,hostOpen,peerOpen,flowError,pair,hostFrame,peerFrame;
const timing=()=>+(performance.now()-started).toFixed(1);
async function until(fn,ms=6000){
 const end=performance.now()+ms;
 do{if(flowError)throw flowError;const x=fn();if(x)return x;await sleep(10);}while(performance.now()<end);
 throw Error('HOST_GATE_TIMEOUT');
}
async function admit(i){
 const cookie=await new Promise((resolve,reject)=>{
  const r=https.request(lab.origin+'/admit',{method:'POST',ca:lab.cert,headers:{Origin:lab.origin}},res=>{
   res.resume();if(res.statusCode!==204)return reject(Error('ADMIT_FAILED'));resolve(res.headers['set-cookie'][0].split(';')[0]);
  });r.setTimeout(2500,()=>r.destroy(Error('ADMIT_TIMEOUT')));r.on('error',reject);r.end(lab.invitations[i]);
 });
 const ws=new WebSocket(lab.origin.replace(/^https:/,'wss:')+'/game/'+i,{ca:lab.cert,headers:{Origin:lab.origin,Cookie:cookie},handshakeTimeout:2500});
 const seat={ws,state:null,armed:null,handler:null,requests:new Map(),id:0,turn:null};
 seats.push(seat);
 ws.on('error',e=>{flowError??=e;});
 ws.on('message',s=>{
  const m=JSON.parse(s);
  if(m.type==='ready'){seat.ready=m;return;}
  if(m.type==='armed'){seat.armed=m;return;}
  if(m.type==='probe'){ws.send(JSON.stringify({op:'probe',nonce:m.nonce}));return;}
  if(m.type==='turn-notice'){
   seat.turn=m;
   if(i===0&&m.packet&&hostOpen?.readyState==='open'){hostFrame=m;hostOpen.send(m.packet);}
   if(i===1)peerFrame=m;
   return;
  }
  const cb=seat.requests.get(m.id);
  if(cb){seat.requests.delete(m.id);clearTimeout(cb.timer);if(m.error)cb.reject(Error(m.error));else cb.resolve(m.value);return;}
  if((m.type==='signal'||m.type==='ice')&&seat.handler)void seat.handler(m).catch(e=>{flowError??=e;});
 });
 await until(()=>seat.ready);
 return seat;
}
function rpc(seat,op,body){
 return new Promise((resolve,reject)=>{
  const id=++seat.id,timer=setTimeout(()=>{seat.requests.delete(id);reject(Error('RPC_TIMEOUT'));},2500);
  seat.requests.set(id,{resolve,reject,timer});seat.ws.send(JSON.stringify({id,op,...body}));
 });
}
try{
 for(let i=0;i<4;i++)await admit(i);
 await until(()=>seats.every(s=>s.armed));
 const state=seats[0].armed.state,epoch=state.epoch;
 assert.equal(state.host,0);
 pair=pairGeneration(seats[0].armed.generations,0,1);
 assert.ok(pair);
 const clients=[0,1].map(i=>{
  const pc=new RTCPeerConnection(opt);pcs.push(pc);
  const seat=seats[i],to=1-i;
  const sendDesc=desc=>rpc(seat,'signal',{pair,description:{...desc,epoch,to}});
  const ice=trickle(pc,{epoch,activeEpoch:()=>epoch,onError:e=>{flowError??=e;},
   sendIce:value=>rpc(seat,'ice',{pair,message:{to,epoch,ice:value}}),
   onTrace:(stage,value)=>{if(candidateType(value)==='host')trace[i][stage]++;}});
  seat.handler=async m=>{
   assert.equal(m.message.pair,pair);
   if(m.type==='ice')return ice.receive(m.message.ice);
   await ice.remote({type:m.message.type,sdp:m.message.sdp});
   if(m.message.type==='offer')await ice.publish(await pc.createAnswer(),sendDesc);
  };
  return {pc,ice,sendDesc};
 });
 const [a,b]=clients;
 hostOpen=a.pc.createDataChannel('lucky-qa-receipt',{ordered:true});
 b.pc.addEventListener('datachannel',({channel})=>{
  peerOpen=channel;peerOpen.addEventListener('message',({data})=>{nativelyReceived=String(data);});
 });
 await a.ice.publish(await a.pc.createOffer(),a.sendDesc);
 await until(()=>hostOpen.readyState==='open'&&peerOpen?.readyState==='open'&&trace.every(t=>t.local>0&&t.acked===t.local&&t.applied>0));
 const connectedMs=timing();
 assert.equal(await rpc(seats[1],'path',{epoch,pair,open:true}),true);
 const rolled=await rpc(seats[0],'play',{epoch,rev:state.rev});
 await until(()=>nativelyReceived&&peerFrame&&seats[2].turn?.packet&&seats[3].turn?.packet);
 assert.equal(peerFrame.packet,undefined);assert.equal(peerFrame.rev,rolled.rev);
 assert.equal(nativelyReceived,hostFrame.packet);
 const key=await crypto.subtle.importKey('jwk',seats[1].ready.key,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 const signed=await decode(seats[1].ready.ctx,Buffer.from(nativelyReceived,'base64url'),key);
 const peerState=apply(rules,state,signed),actual=await lab.inspect();
 assert.deepEqual(peerState.game,actual.state.game);
 assert.equal(peerState.rev,1);assert.equal(actual.metrics.rolls,1);
 assert.equal(actual.metrics.notices,1);assert.equal(actual.metrics.pushed,2);assert.equal(actual.metrics.repairs,0);
 console.log(JSON.stringify({scope:'native QA Host and peer over loopback only; real Lucky Game WSS signaling and ICE/DTLS/SCTP',
  hostCandidateTrace:trace[0],peerCandidateTrace:trace[1],signalingResponses:actual.metrics.signals,
  dataChannelReadyMs:connectedMs,signedReceiptBytes:Buffer.from(nativelyReceived,'base64url').length,
  verifiedDirectReceipts:1,wssFallbackPeers:2,wssRepairs:0,revision:peerState.rev,boardAgrees:true}));
}finally{
 for(const pc of pcs)await pc.close();
 for(const seat of seats){for(const c of seat.requests.values())clearTimeout(c.timer);seat.ws.terminate();}
 await lab.close();
}
