import assert from 'node:assert/strict';
import {test} from 'node:test';
import {routeMeter} from './route-meter.mjs';
const a={epoch:1,rev:1,host:0}, b={epoch:1,rev:2,host:0};
test('count first verified path, even when the P2P receipt precedes notice',()=>{
 const m=routeMeter(2);m.received(a,'p2p');m.notice(a);m.received(a,'wss');m.notice(b);m.received(b,'wss');
 assert.deepEqual(m.report(),{p2p:1,wss:1,missing:0,snapshot:0,expected:2,p2pShare:.5});
});
test('do not count host control receipt or omit missing from expected',()=>{
 const m=routeMeter(0);m.notice(a);m.received(a,'wss');m.notice({...b,host:1});
 assert.deepEqual(m.report(),{p2p:0,wss:0,missing:1,snapshot:0,expected:1,p2pShare:null});
});
test('old epoch and duplicate receipt do not inflate revision totals',()=>{
 const m=routeMeter(0);m.notice({...a,host:1});m.received(a,'p2p');m.received(a,'wss');m.received({...a,epoch:2},'wss');
 assert.deepEqual(m.report(),{p2p:1,wss:0,missing:0,snapshot:0,expected:1,p2pShare:1});
});

test('snapshot can cover a lost notice but is not a verified receipt or route',()=>{
 const m=routeMeter(2);m.notice(a);m.notice(b);m.snapshot({...a,epoch:2});
 assert.deepEqual(m.report(),{p2p:0,wss:0,missing:1,snapshot:1,expected:2,p2pShare:null});
});

test('uses an observer clock to separate repair from push-to-DOM and excludes host control',()=>{
 let t=0;
 const m=routeMeter(2,()=>t);
 m.notice(a);t=240;m.repairRequested(a);t=253;m.received(a,'wss','repair');
 m.notice(b);t=260;m.received(b,'wss','push',255);t=280;m.rendered(1);
 assert.deepEqual(m.timing(),{repairRequested:1,repairRequestToVerifiedMs:[13],pushArrivalToDomMs:[]});
 t=290;m.rendered(2);
 m.notice({...b,rev:3,host:2});m.received({...b,rev:3},'wss','push',290);m.rendered(3);
 assert.deepEqual(m.timing(),{repairRequested:1,repairRequestToVerifiedMs:[13],pushArrivalToDomMs:[35]});
});

test('requested repair that reconciles by snapshot is not measured as a verified repair',()=>{
 let t=12;
 const m=routeMeter(2,()=>t);
 m.notice(a);m.repairRequested(a);m.repairRequested(a);t=20;m.snapshot(a);m.rendered(1);
 assert.deepEqual(m.timing(),{repairRequested:1,repairRequestToVerifiedMs:[],pushArrivalToDomMs:[]});
 assert.equal(m.report().snapshot,1);
});
