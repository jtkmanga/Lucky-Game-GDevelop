'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {makePriorityPool}=require('./hold-profile/runtime/backend/supabase/priority-pool.cjs');
const raw=()=>({connect:async()=>({query:async()=>({rows:[]}),release(){}}),end:async()=>{}});
test('fixed 2 shared sessions, prefers turns without starving background',async()=>{
 const q=makePriorityPool(raw(),{turnBurst:2});
 const a=await q.general.connect(),b=await q.general.connect(),seq=[];
 const one=(name,lane)=>lane.connect().then(c=>{seq.push(name);c.release();});
 const bg=one('g',q.general),p1=one('t1',q.turn),p2=one('t2',q.turn),p3=one('t3',q.turn);
 a.release();await Promise.all([bg,p1,p2,p3]);b.release();
 assert.deepEqual(seq,['t1','t2','g','t3']);assert.equal(q.stats().maxActive,2);await q.close();
});
test('checkout deadline and max queue bound do not permit late queries',async()=>{
 const q=makePriorityPool(raw(),{timeoutMs:20,maxWaiting:1});
 const a=await q.general.connect(),b=await q.general.connect();
 const pending=q.turn.connect();
 await assert.rejects(q.general.connect(),{code:'POOL_WAIT_LIMIT'});
 await assert.rejects(pending,{code:'POOL_CHECKOUT_DEADLINE'});
 a.release();b.release();assert.equal(q.stats().expired,1);await q.close();
});
test('no query is run when raw connection arrives after deadline',async()=>{
 let handed,release=0,calls=0;
 const raw={connect:()=>new Promise(resolve=>{handed=resolve;}),end:async()=>{}};
 const q=makePriorityPool(raw,{timeoutMs:20});
 await assert.rejects(q.turn.query('SELECT 1'),{code:'POOL_CHECKOUT_DEADLINE'});
 handed({release(){release++;},query(){calls++;}});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(release,1);assert.equal(calls,0);
 await q.close();
});
