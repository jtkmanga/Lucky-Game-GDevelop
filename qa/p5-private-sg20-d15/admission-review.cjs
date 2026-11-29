'use strict';
// Pure offline checklist evaluator, NOT a credential verifier or deploy tool.
// Inputs must come from verified operator/API readback; no inferred approvals.
const ID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const SHA=/^[a-f0-9]{40}$/;
const TARGET='asia-southeast1-eqsg3a';
const BASELINE=Object.freeze({
 environment:'e0202327-924e-4913-9a3b-6c4493b2c31b',
 service:'b78b5c66-746f-4d4d-b6e0-263e9b180da0',
 deployment:'acdfb803-64a3-42b9-8287-c52ebd640a55',
 databaseRef:'tpwmcozkzlvolehozzri',
});
function review(p,observed,now=Date.now()){
 const errors=[];
 const need=(ok,name)=>{if(!ok)errors.push(name);};
 const pp=p??{},o=observed??{},services=Array.isArray(pp.services)?pp.services:[];
 need(ID.test(pp.environment??'')&&pp.environment!==BASELINE.environment&&o.environment===pp.environment,'isolated-environment');
 need(ID.test(pp.run??'')&&o.run===pp.run,'run-binding');
 need(SHA.test(pp.commit??'')&&pp.commit===o.commit,'commit-pin');
 need(o.baselineDeployment===BASELINE.deployment&&o.baselineUnchanged===true,'baseline-drift');
 need(pp.region===TARGET&&o.region===TARGET,'region');
 need(pp.maxConnections===20&&pp.maxRooms===5&&pp.maxTurns===4,'workload-scope');
 need(services.length===3&&services.every(x=>x&&typeof x==='object'),'service-shape');
 const ids=services.filter(Boolean).map(x=>x.service);
 const deployIds=services.filter(Boolean).map(x=>x.deployment);
 need(new Set(ids).size===3&&ids.every(id=>ID.test(id)&&id!==BASELINE.service),'service-pins');
 need(new Set(deployIds).size===3&&deployIds.every(id=>ID.test(id)&&id!==BASELINE.deployment),'deployment-pins');
 const observedServices=Array.isArray(o.services)?o.services:[];
 need(observedServices.length===3&&services.every(x=>x&&observedServices.some(y=>y&&y.service===x.service&&
   y.deployment===x.deployment&&y.healthy===true&&y.replicas===1&&y.restart==='NEVER'&&y.volumes===0&&
   Array.isArray(y.publicRoutes)&&y.publicRoutes.length===0&&typeof y.internalHost==='string'&&
   /^[a-z0-9-]+\.railway\.internal$/.test(y.internalHost))),'private-deployment-readback');
 need(pp.dbRef===BASELINE.databaseRef&&o.dbRef===BASELINE.databaseRef,'staging-db-ref');
 need(typeof pp.role==='string'&&/^lg_p5p_[a-f0-9]{24}$/.test(pp.role??'')&&o.role===pp.role&&
   o.legacyAccess===false&&o.namespaceExposed===false&&o.legacyLockShared===false&&
   o.preparedTransactions===0,'scoped-writer');
 need(o.tlsVerified===true&&o.freshSessionMode===true,'managed-session-proof');
 const start=pp.armedAt,end=pp.expiresAt,intake=pp.intakeStop,tx=o.transactionTimeoutMs;
 need([start,end,intake,now,tx].every(Number.isSafeInteger)&&start<=now&&now<intake&&
   start<intake&&end-start<=900000&&tx>0&&end-intake>=tx+800,'bounded-window');
 // A scoped dashboard stop is useful operational evidence, not proof
 // that a headless, environment-token controller can retire three services.
 need(o.externalRemovalByDeployment===true&&o.externalRemovalMethod==='environment-scoped-api'&&
   o.externalRemovalCredentialScoped===true&&o.independentWriterRetire===true,'retirement-readback');
 need(typeof pp.maxUsd==='number'&&pp.maxUsd>0&&pp.maxUsd<=.25&&
   o.approvedMaxUsd===pp.maxUsd&&o.ownerApprovedRun===pp.run&&
   o.providerBudgetBoundVerified===true,'explicit-budget');
 return {eligible:errors.length===0,blockers:errors};
}
module.exports={review};
