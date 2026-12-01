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
 assert.deepEqual(events,[sdp,candidate,null]);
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
