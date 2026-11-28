'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {getPeriod}=require('../../backend/storage/score-periods.cjs');
const {selectNextCatchup}=require('./catchup-plan.cjs');
const now=Date.parse('2026-11-28T17:00:00Z');
const DAY=86400000;
const make=(mode,startMs)=>getPeriod(mode,startMs);
function fixture(mode,depth,has=[]){
 const span=(mode==='free'?7:1)*DAY;
 const from=now-depth*span;
 return {mode,nowMs:now,verifiedFrom:{free:now,vip:now,[mode]:from},
  archives:has.map(i=>make(mode,from+i*span)),completeRead:true};
}
for(const mode of ['free','vip']){
 test(mode+' picks limit-seven earliest eligible window without writing',()=>{
  const f=fixture(mode,7,[1,3,5]);
  assert.deepEqual(selectNextCatchup(f),{status:'review_one',target:make(mode,f.verifiedFrom[mode]),missingOlder:[]});
 });
 test(mode+' reports old gap instead of silently selecting newer complete windows',()=>{
  const f=fixture(mode,8,[1,3,5]);
  assert.deepEqual(selectNextCatchup(f),{status:'hold_aged_out',target:null,missingOlder:[make(mode,f.verifiedFrom[mode])]});
  assert.equal(selectNextCatchup(fixture(mode,1,[0])).status,'nothing_to_close');
 });
}
test('refuses incomplete privileged read or fabricated mode',()=>{
 assert.throws(()=>selectNextCatchup({...fixture('vip',1),completeRead:false}),/UNVERIFIED/);
 assert.throws(()=>selectNextCatchup({...fixture('vip',1),mode:'demo'}),/MODE/);
});
