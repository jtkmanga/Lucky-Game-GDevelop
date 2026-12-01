// Actual ICE/DTLS/SCTP on loopback with deliberately delayed candidate delivery.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {setTimeout as wait} from 'node:timers/promises';
import {trickle} from './trickle.mjs';
import {routeCandidate} from './signal-scope.mjs';
const {RTCPeerConnection}=createRequire(import.meta.url)(process.env.LUCKY_WERIFT_PATH??'werift');
const opts={iceServers:[],iceUseDefaultStunServer:false,iceUseTcp:false,iceUseIpv6:false,
 iceInterfaceAddresses:{udp4:'127.0.0.1'},iceAdditionalHostAddresses:['127.0.0.1']};
const a=new RTCPeerConnection(opts),b=new RTCPeerConnection(opts);
let left,right, issues=[],forwarded=0,ends=0,offersAt,answersAt, earliestCandidate;
const setup=performance.now(),state={host:0,epoch:2,seats:[0,1]};
const send=(from,to,remote)=>async ice=>{
 const value=routeCandidate({to,epoch:2,ice},from,state);
 await wait(150);
 if(ice?.candidate){forwarded++;earliestCandidate??=performance.now();}else ends++;
 await remote().receive(value.ice);
};
left=trickle(a,{epoch:2,activeEpoch:()=>2,sendIce:send(0,1,()=>right),onError:e=>issues.push(e.name)});
right=trickle(b,{epoch:2,activeEpoch:()=>2,sendIce:send(1,0,()=>left),onError:e=>issues.push(e.name)});
const dc=a.createDataChannel('late-candidate',{ordered:true});
let remote=null, result=null;
b.addEventListener('datachannel',({channel})=>{remote=channel;remote.addEventListener('message',({data})=>{result=data;});});
const before=()=>performance.now()-setup;
try{
 await left.publish(await a.createOffer(),async desc=>{assert.ok(!desc.sdp.includes('a=candidate:'));offersAt=performance.now();await right.remote(desc);});
 await right.publish(await b.createAnswer(),async desc=>{assert.ok(!desc.sdp.includes('a=candidate:'));answersAt=performance.now();await left.remote(desc);});
 const end=performance.now()+4000;
 while((dc.readyState!=='open'||remote?.readyState!=='open'||ends!==2)&&performance.now()<end)await wait(15);
 assert.equal(dc.readyState,'open');assert.equal(remote?.readyState,'open');assert.equal(ends,2);
 dc.send('late ICE ok');
 while(result===null&&performance.now()<end)await wait(10);
 assert.equal(String(result),'late ICE ok');
 assert.ok(forwarded>=2&&earliestCandidate>Math.min(offersAt,answersAt));assert.deepEqual(issues,[]);
 console.log(JSON.stringify({scope:'actual local WebRTC, no Chromium, STUN or external network',
  descriptionsWithoutCandidates:2,candidatesDelivered:forwarded,endMarkers:ends,dataChannelMessageVerified:true,
  totalMs:+before().toFixed(2)}));
}finally{left.close();right.close();}
