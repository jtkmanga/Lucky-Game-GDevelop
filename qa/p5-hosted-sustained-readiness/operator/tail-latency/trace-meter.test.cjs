'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {makeMeter,sampled}=require('./trace-meter.cjs');
const id='0f000000-0000-4000-8000-000000000001';
test('joins exact room revision with seat-scoped clock samples, never synthesizes missing stages',()=>{
 assert.equal(sampled(id,1),true);assert.equal(sampled(id,2),false);
 const m=makeMeter({limit:1});
 const put=(k,t,seat)=>m.mark(id,1,k,t,seat);
 put('sent',100);put('queued',108);put('ownerStart',153);put('pgStart',154);put('pgDone',172);put('pub',173);
 put('peer',181,2);put('ws',187,2);put('client',191,2);put('client',182,0);put('client',199,1);
 assert.equal(m.stats(90,200).metrics.complete.n,0);
 put('client',181,3);put('ownerStart',50); // duplicate must not overwrite the first evidence
 const r=m.stats(90,200);
 for(const [k,v] of Object.entries({queuedToOwner:45,rules:1,pgCommit:18,peerIpc:8,peerToWs:6,wsToClient:4,complete:99}))
  assert.equal(r.metrics[k].p95,v,k);
 assert.equal(r.metrics.offer.n,0);assert.equal(m.stats(101,200).selected,0);
 m.mark('0f000000-0000-4000-8000-000000000002',1,'sent',190);
 assert.equal(m.stats(90,200).dropped,1);
});
