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
