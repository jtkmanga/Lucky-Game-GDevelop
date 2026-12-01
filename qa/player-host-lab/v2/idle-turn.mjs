import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {setTimeout as sleep} from 'node:timers/promises';
import {rtcPair} from '../transport.mjs';
import {openRelayMeter} from './udp-meter.mjs';
const req=createRequire(import.meta.url);
const {RTCPeerConnection}=req(process.env.LUCKY_WERIFT_PATH??'werift');
const port=Number(process.env.LUCKY_LOCAL_TURN_PORT);
assert.ok(port>=55000&&port<56000);
const meter=await openRelayMeter(port);
const links=[];
try{
 const cfg={iceServers:[{urls:'turn:127.0.0.1:'+meter.port+'?transport=udp',
  username:process.env.LUCKY_LOCAL_TURN_USER,credential:process.env.LUCKY_LOCAL_TURN_PASS}],
  iceUseDefaultStunServer:false,iceUseIpv6:false,iceUseTcp:false,
  iceInterfaceAddresses:{udp4:'127.0.0.1'},iceAdditionalHostAddresses:['127.0.0.1'],iceTransportPolicy:'relay'};
 for(let i=0;i<3;i++){
  const p=await rtcPair(async x=>x,cfg,RTCPeerConnection);links.push(p);
  const r=await p.stats();assert.equal(r.local,'relay');assert.equal(r.remote,'relay');
 }
 await sleep(800);
 const begin=meter.sample(),at=performance.now();
 await sleep(36000);
 const end=meter.sample(),sec=(performance.now()-at)/1000;
 const down=end.turnDown-begin.turnDown,up=end.turnUp-begin.turnUp;
 console.log(JSON.stringify({mode:'real local TURN idle room; no IP/UDP headers in application counters',links:links.length,
  sec,down,up,turnDownBytesSecPerLink:down/sec/links.length,turnUpBytesSecPerLink:up/sec/links.length}));
}finally{
 for(const p of links)p.close();
 meter.close();
}
