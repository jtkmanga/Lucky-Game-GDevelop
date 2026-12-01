import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import {trickle} from './trickle.mjs';
import {routeCandidate} from './signal-scope.mjs';
const sdp={type:'offer',sdp:'v=0\r\n'};
const candidate={candidate:'candidate:fixture',sdpMid:'0',sdpMLineIndex:0,usernameFragment:null};
const peer=()=>({async setRemoteDescription(){},async setLocalDescription(){},async addIceCandidate(){},close(){}});
test('send SDP immediately; next candidate arrives after it',async()=>{
 const pc=peer(),events=[];
 const ice=trickle(pc,{epoch:2,activeEpoch:()=>2,sendIce:c=>events.push(c)});
 await ice.publish(sdp,d=>events.push(d));
 pc.onicecandidate({candidate});pc.onicecandidate({candidate:{...candidate,candidate:''}});
 pc.onicecandidate({candidate:null});await tick();
 assert.deepEqual(events,[sdp,candidate,{...candidate,candidate:''}]);
});
test('queue early remote ICE in order, then add candidates after remote SDP',async()=>{
 const pc=peer(),events=[];
 pc.setRemoteDescription=async()=>{events.push('sdp');};
 pc.addIceCandidate=async c=>{events.push(c);};
 const link=trickle(pc,{epoch:2,activeEpoch:()=>2,sendIce(){}});
 await link.receive(candidate);assert.deepEqual(events,[]);
 await link.remote(sdp);await link.receive(null);
 assert.deepEqual(events,['sdp',candidate,null]);
});
test('changed epoch discards queued and later candidates',async()=>{
 const pc=peer(),events=[];let current=2;
 pc.addIceCandidate=async x=>{events.push(x);};
 const link=trickle(pc,{epoch:2,activeEpoch:()=>current,sendIce:x=>events.push(x)});
 await link.receive(candidate);current++;
 await link.remote(sdp);await link.receive(candidate);pc.onicecandidate({candidate});link.close();await tick();
 assert.deepEqual(events,[]);
});
test('never grows candidate buffers past their bounded scope',async()=>{
 const pc=peer(),link=trickle(pc,{epoch:2,activeEpoch:()=>2,sendIce(){}});
 for(let i=0;i<32;i++)await link.receive(candidate);
 await assert.rejects(()=>link.receive(candidate),/ICE_BOUNDED/);
});
test('route only host-to-peer, validate structured candidate or end marker',()=>{
 const current={host:1,epoch:2,seats:[0,1,2,3]},m={to:0,epoch:2,ice:candidate};
 assert.equal(routeCandidate(m,1,current).to,0);
 assert.equal(routeCandidate({...m,ice:null},1,current).ice,null);
 assert.throws(()=>routeCandidate(m,2,current),/SIGNAL_DIRECTION/);
 assert.throws(()=>routeCandidate({...m,epoch:1},1,current),/SIGNAL_EPOCH/);
 assert.throws(()=>routeCandidate({...m,ice:{...candidate,sdpMid:null,sdpMLineIndex:null}},1,current),/ICE_VALUE/);
});

test('diagnostic keeps candidate category only, excluding addresses and ICE payload',async()=>{
 const {candidateType}=await import('./trickle.mjs');
 assert.equal(candidateType({candidate:'candidate:1 1 udp 2122260223 192.0.2.7 59999 typ srflx raddr 198.51.100.7 rport 1234'}),'srflx');
 assert.equal(candidateType({candidate:'candidate:2 typ attacker'}),null);
 assert.equal(candidateType(null),null);
});

test('passes a scoped end marker once without losing its generation or blocking other transports',async()=>{
 const {trickle}=await import('./trickle.mjs');
 const pc={setLocalDescription:async()=>{},close(){}},sent=[];
 const x=trickle(pc,{epoch:1,activeEpoch:()=>1,sendIce:ice=>sent.push(ice)});
 await x.publish({type:'offer',sdp:'v=0'},async()=>{});
 const end={candidate:'',sdpMid:'0',sdpMLineIndex:0,usernameFragment:'u1'};
 pc.onicecandidate({candidate:end});
 pc.onicecandidate({candidate:end});
 pc.onicecandidate({candidate:{candidate:'candidate:2 1 udp 100 192.0.2.2 4000 typ host',sdpMid:'1',sdpMLineIndex:1}});
 pc.onicecandidate({candidate:null});
 await new Promise(r=>setImmediate(r));
 assert.deepEqual(sent[0],end);
 assert.equal(sent.length,2);
 assert.equal(sent[1].sdpMid,'1');
});

test('exports ICE connectivity-check count without raw identifiers or network addresses',async()=>{
 const {summarizeIceChecks}=await import('./trickle.mjs');
 const stats=[{type:'transport',selectedCandidatePairId:'private'},
  {type:'candidate-pair',id:'private',state:'failed',requestsSent:7,responsesReceived:0},
  {type:'candidate-pair',state:'succeeded',nominated:true,requestsSent:2,responsesReceived:1,address:'192.0.2.4'}];
 assert.deepEqual(summarizeIceChecks(stats),{pairs:2,checksSent:9,responsesReceived:1,nominated:1,states:{failed:1,succeeded:1}});
});
