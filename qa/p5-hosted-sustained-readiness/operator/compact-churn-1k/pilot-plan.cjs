'use strict';
// Planning gate only. No network files, credentials, provider invocations or authority.
const policy=Object.freeze({
 actors:1000,rooms:250,lifetimeRooms:500,receipts:12000,steadySeconds:120,turnCadenceMs:5000,
 replicas:6,listenerReplicas:5,cpuPerReplica:1,ramGbPerReplica:0.5,wallMinutes:15,
 railwayEgressBudgetGb:0.75,computeCpuUsdPerMin:0.000463,ramUsdPerGbMin:0.000231,
 egressUsdPerGb:0.05,proposedUsd:0.15,minSupabaseUncachedRemainingGb:1.0,
 maxSupabasePilotReadGb:0.5,minDbSizeQuotaHeadroomMb:125,minDiskHeadroomMb:600,
 minEffectiveWriterPoolSlots:13
});
function check(e={}){
 const compute=policy.replicas*policy.wallMinutes*(policy.cpuPerReplica*policy.computeCpuUsdPerMin
  +policy.ramGbPerReplica*policy.ramUsdPerGbMin);
 const network=policy.railwayEgressBudgetGb*policy.egressUsdPerGb;
 const estimate=+(compute+network).toFixed(6);
 const missing=[];
 const requiredTrue=['exactHostedShaVerified','scopedApprovalMatchesCandidate','privateNoDomain','supabaseScopeEndToEnd',
  'scopedEgressStopRehearsed','exactDeploymentStopsRehearsed','noRestartVerified','replicaLimitsVerified',
  'isolatedFromProduction','cleanupPathVerified'];
 for(const k of requiredTrue)if(e[k]!==true)missing.push(k);
 for(const [k,min] of Object.entries({
  approvedUsd:policy.proposedUsd,uncachedRemainingGb:policy.minSupabaseUncachedRemainingGb,
  dbSizeQuotaHeadroomMb:policy.minDbSizeQuotaHeadroomMb,diskHeadroomMb:policy.minDiskHeadroomMb,
  effectiveWriterPoolSlots:policy.minEffectiveWriterPoolSlots
 }))if(typeof e[k]!=='number'||!Number.isFinite(e[k])||e[k]<min)missing.push(k);
 return {
  status:missing.length?'HOLD':'ELIGIBLE_FOR_OWNER_CONFIRMED_OPERATOR_PREFLIGHT',
  missing,modeledComputeUsd:+compute.toFixed(6),modeledRailwayEgressUsd:+network.toFixed(6),
  modeledRailwayTotalUsd:estimate,proposedCeilingUsd:policy.proposedUsd,
  arithmeticReserveUsd:+(policy.proposedUsd-estimate).toFixed(6),
  steadyOpportunities:policy.rooms*policy.steadySeconds*1000/policy.turnCadenceMs,
  automaticDeployment:false,policy
 };
}
module.exports={check};
if(require.main===module)console.log(JSON.stringify(check(),null,2));
