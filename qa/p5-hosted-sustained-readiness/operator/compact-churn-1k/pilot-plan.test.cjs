'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),{check}=require('./pilot-plan.cjs');
const all=Object.fromEntries(check().missing.map(k=>[k,true]));
Object.assign(all,{approvedUsd:.15,uncachedRemainingGb:1,dbSizeQuotaHeadroomMb:125,diskHeadroomMb:600,effectiveWriterPoolSlots:13});
test('pilot is held by default; estimate is not authorization',()=>{
 const x=check();a.equal(x.status,'HOLD');a.equal(x.modeledRailwayTotalUsd,.089565);
 a.equal(x.steadyOpportunities,6000);a.equal(x.automaticDeployment,false);
});
test('100-player residual funds do not imply candidate-specific approval',()=>{
 const x=check({...all,approvedUsd:.4307,scopedApprovalMatchesCandidate:false});
 a.deepEqual(x.missing,['scopedApprovalMatchesCandidate']);
});
test('insufficient or unknown headroom all fail closed',()=>{
 const x=check({...all,uncachedRemainingGb:.99,dbSizeQuotaHeadroomMb:'125',diskHeadroomMb:NaN,effectiveWriterPoolSlots:12});
 a.deepEqual(x.missing,['uncachedRemainingGb','dbSizeQuotaHeadroomMb','diskHeadroomMb','effectiveWriterPoolSlots']);
});
test('even valid scope can only permit operator preflight, never deploy',()=>{
 const x=check(all);a.deepEqual(x.missing,[]);a.equal(x.status,'ELIGIBLE_FOR_OWNER_CONFIRMED_OPERATOR_PREFLIGHT');a.equal(x.automaticDeployment,false);
});
