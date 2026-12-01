import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {rtcPair} from './transport.mjs';
import {exercise} from './browser.mjs';
import {startLab} from './server.mjs';
const req=createRequire(import.meta.url);
const werift=req(process.env.LUCKY_WERIFT_PATH??'werift');
const rulesPath=resolve(process.env.LUCKY_RULES_PATH),rules=req(rulesPath);
const turn=process.env.LUCKY_LOCAL_TURN_PORT?{
 urls:'turn:127.0.0.1:'+process.env.LUCKY_LOCAL_TURN_PORT+'?transport=udp',
 username:process.env.LUCKY_LOCAL_TURN_USER,credential:process.env.LUCKY_LOCAL_TURN_PASS
}:undefined;
const lab=await startLab({rulesPath,turn});
try{
 const makePair=async signal=>{
   const p=await rtcPair(signal,{iceServers:turn?[turn]:[],iceUseDefaultStunServer:false,
    iceUseIpv6:false,iceUseTcp:false,
    iceInterfaceAddresses:{udp4:'127.0.0.1'},iceAdditionalHostAddresses:['127.0.0.1'],
    iceTransportPolicy:turn?'relay':'all'},werift.RTCPeerConnection);
   return p;
 };
 const result=await exercise({base:lab.origin,rules,makePair});
 const pathMode=turn?'relay':'host';
 for(const p of [result.pure,result.hybrid]){
   assert.equal(p.fabric,'rtc');assert.equal(p.survivors,3);assert.ok(p.finalRevision>=18);
   assert.equal(p.ice.length,5);assert.equal(p.iceFinal.length,5);
   assert.ok(p.ice.every(x=>x.local===pathMode&&x.remote===pathMode),JSON.stringify(p.ice));
   assert.ok(p.iceFinal.every(x=>x.sent>0));
   assert.ok(p.skips>0);
 }
 assert.equal(result.pure.retainedAccepted,false);assert.equal(result.hybrid.retainedAccepted,true);
 assert.equal(result.audit.dbCalls,0);
 console.log(JSON.stringify({engine:'werift 0.29.1 / Node '+process.versions.node,path:pathMode,...result,http:lab.metrics}));
}finally{await lab.close();}
