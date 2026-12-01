'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {createWakeRouter}=require('./relay-wake-router.cjs');
test('only the live destination child receives a bounded hint; it carries no turn or credentials',()=>{
 const r=createWakeRouter(),a=new EventEmitter(),b=new EventEmitter(),out=[];
 b.connected=true;b.send=(m,cb)=>{out.push(m);cb();};
 r.register(a,'owner-a');r.register(b,'owner-b');
 a.emit('message',{op:'qaRelayWake',owner:'owner-b',extra:'not forwarded'});
 a.emit('message',{op:'qaRelayWake',owner:'owner-b'});
 a.emit('message',{op:'qaRelayWake',owner:'outside'});
 b.emit('exit');a.emit('message',{op:'qaRelayWake',owner:'owner-b'});
 assert.deepEqual(out,[{op:'qaRelayWake',owner:'owner-b'}]);
 assert.equal(r.stats().forwarded,1);assert.equal(r.stats().coalesced,1);
});
