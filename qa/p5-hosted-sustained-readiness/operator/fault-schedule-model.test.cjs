'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),{nominal,simulate}=require('./fault-schedule-model.cjs');
const fixture=f=>Array.from({length:250},(_,id)=>({id,listener:id%5,readyMs:0,durationMs:32000,...f?.(id)}));
test('legacy 120-second cadence cannot express full 250-room coverage',()=>{
 a.deepEqual(nominal({rooms:250,spacing:120000}),{planned:250,due:30,lastDueMs:29925000});
 a.deepEqual(nominal({rooms:250,spacing:12000}),{planned:250,due:250,lastDueMs:3033000});
});
test('five modeled listener groups rotate faults, with never more than one per listener and three global',()=>{
 const r=simulate(fixture());
 a.deepEqual([r.planned,r.due,r.started,r.modeledComplete,r.deferred,r.outsideWindow,r.peak,r.lastFinishMs],[250,250,250,250,0,0,3,3065000]);
 for(let k=0;k<5;k++){
  const s=r.rows.filter(x=>x.listener===k);
  a.equal(s.length,50);
  a.ok(s.every((x,i)=>!i||x.startMs>=s[i-1].finishMs));
 }
});
test('a no-op readiness defer stays eligible and missing cases are not counted',()=>{
 const r=simulate(fixture(i=>i===0?{readyMs:120000}:i===249?{readyMs:3479000}:{}));
 a.equal(r.rows[0].status,'modeled_complete');a.equal(r.rows[0].deferred,true);
 a.equal(r.rows[249].status,'outside_window');a.equal(r.outsideWindow,1);a.equal(r.modeledComplete,249);
});
test('a listener-skewed population misses cases without increasing overlap or claiming a pass',()=>{
 const r=simulate(fixture(()=>({listener:0,durationMs:32000})));
 a.equal(r.peak,1);a.equal(r.modeledComplete,107);a.equal(r.outsideWindow,143);
});
