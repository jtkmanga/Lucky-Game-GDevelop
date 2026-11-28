'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {planArchiveCoverage:run}=require('./coverage-plan.cjs');
const t=x=>Date.parse(x+'T17:00:00Z');
const now=t('2026-11-28');
const cfg={verifiedFrom:{free:t('2026-11-14'),vip:t('2026-11-25')},nowMs:now,completeRead:true};
const row=(mode,a,b)=>({mode,startMs:t(a),endMs:t(b)});
const past=[
 row('free','2026-11-14','2026-11-21'),row('free','2026-11-21','2026-11-28'),
 row('vip','2026-11-25','2026-11-26'),row('vip','2026-11-26','2026-11-27'),
 row('vip','2026-11-27','2026-11-28')
];
test('separates current closer targets from missed closed periods across mode/date boundary',()=>{
 const a=run({...cfg,archives:[past[0],past[3]]});
 assert.equal(a.verifiedCount,2);
 assert.deepEqual(a.immediatePrevious,[past[1],past[4]]);
 assert.deepEqual(a.requiresCatchUp,[past[2]]);
});
test('no missing when all have been archived; never calls the open period missing',()=>{
 for(const offset of [0,1,2000]){
  const a=run({...cfg,nowMs:now+offset,archives:past});
  assert.deepEqual(a,{verifiedCount:5,immediatePrevious:[],requiresCatchUp:[]});
 }
});
test('refuses incomplete, foreign, duplicate and overlapping metadata, misaligned epoch and limits',()=>{
 for(const archives of [
   [past[0],past[0]], [row('vip','2026-11-28','2026-11-29')],
   [row('free','2026-11-21','2026-11-29')], [row('vip','2026-11-24','2026-11-25')]
 ]) assert.throws(()=>run({...cfg,archives}),/COVERAGE_ROW/);
 assert.throws(()=>run({...cfg,archives:[],completeRead:false}),/UNVERIFIED/);
 assert.throws(()=>run({...cfg,verifiedFrom:{...cfg.verifiedFrom,free:cfg.verifiedFrom.free+1},archives:[]}),/EPOCH/);
 assert.throws(()=>run({...cfg,verifiedFrom:{...cfg.verifiedFrom,vip:t('2026-05-25')},archives:[]}),/LIMIT/);
});
