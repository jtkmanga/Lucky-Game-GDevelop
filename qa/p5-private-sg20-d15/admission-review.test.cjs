'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {review}=require('./admission-review.cjs');
const id=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
function scenario(){
 const p={environment:id(1),run:id(2),region:'asia-southeast1-eqsg3a',commit:'a'.repeat(40),
  services:[0,1,2].map(i=>({service:id(10+i),deployment:id(20+i)})),
  dbRef:'tpwmcozkzlvolehozzri',role:'lg_p5p_'+'a'.repeat(24),maxConnections:20,maxRooms:5,maxTurns:4,
  armedAt:1000,intakeStop:10000,expiresAt:13000,maxUsd:.25};
 const o={environment:p.environment,run:p.run,region:p.region,commit:p.commit,
  baselineDeployment:'acdfb803-64a3-42b9-8287-c52ebd640a55',baselineUnchanged:true,
  services:p.services.map((s,i)=>({...s,healthy:true,replicas:1,restart:'NEVER',volumes:0,publicRoutes:[],
   internalHost:'qa-'+i+'.railway.internal'})),dbRef:p.dbRef,role:p.role,legacyAccess:false,
  namespaceExposed:false,legacyLockShared:false,preparedTransactions:0,tlsVerified:true,freshSessionMode:true,
  transactionTimeoutMs:1500,externalRemovalByDeployment:true,externalRemovalMethod:'environment-scoped-api',externalRemovalCredentialScoped:true,independentWriterRetire:true,
  ownerApprovedRun:p.run,approvedMaxUsd:.25,providerBudgetBoundVerified:true};
 return [p,o];
}
test('review denies absent or malformed readback',()=>assert.equal(review(null,{},2200).eligible,false));
test('complete synthetic evidence reaches review eligibility (no credentials, no deploy)',()=>{
 assert.deepEqual(review(...scenario(),2200),{eligible:true,blockers:[]});
});
for(const [name,alter] of [
 ['isolated-environment',(p,o)=>p.environment=o.environment='e0202327-924e-4913-9a3b-6c4493b2c31b'],
 ['baseline-drift',(p,o)=>o.baselineUnchanged=false],
 ['commit-pin',(p,o)=>o.commit='b'.repeat(40)],
 ['deployment-pins',(p,o)=>p.services[0].deployment=p.services[1].deployment],
 ['private-deployment-readback',(p,o)=>o.services[0].publicRoutes=['example.test']],
 ['private-deployment-readback',(p,o)=>o.services[2].internalHost='example.test'],
 ['staging-db-ref',(p,o)=>o.dbRef='llbkxnazkliskzcureec'],
 ['scoped-writer',(p,o)=>o.legacyAccess=true],
 ['scoped-writer',(p,o)=>o.legacyLockShared=true],
 ['managed-session-proof',(p,o)=>o.freshSessionMode=false],
 ['bounded-window',(p,o)=>p.expiresAt=p.intakeStop+o.transactionTimeoutMs+799],
 ['workload-scope',(p,o)=>p.maxConnections=100],
 ['retirement-readback',(p,o)=>o.externalRemovalByDeployment=false],
 ['retirement-readback',(p,o)=>o.externalRemovalMethod='dashboard'],
 ['retirement-readback',(p,o)=>o.externalRemovalCredentialScoped=false],
 ['explicit-budget',(p,o)=>o.providerBudgetBoundVerified=false],
 ['explicit-budget',(p,o)=>o.ownerApprovedRun=id(777)],
 ]){
 test('rejects '+name,()=>{const [p,o]=scenario();alter(p,o);assert.ok(review(p,o,2200).blockers.includes(name));});
}
