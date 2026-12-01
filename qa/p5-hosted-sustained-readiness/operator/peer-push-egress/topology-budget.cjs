'use strict';
// Board traffic is not the same meter as Supabase uncached egress.
// Extrapolate only the controlled measurement, not production load/pricing.
function estimate({downBytes,windowMs,allowanceBytes=5e9,days=30}){
 if(!Number.isSafeInteger(downBytes)||downBytes<=0||
    !Number.isSafeInteger(windowMs)||windowMs<=0||
    !Number.isSafeInteger(allowanceBytes)||allowanceBytes<=0||
    !Number.isSafeInteger(days)||days<=0||days>366)throw Error('invalid usage basis');
 const activeRate=downBytes/windowMs*1000,month=days*86400;
 const budgetRate=allowanceBytes/month;
 return {activeRate,budgetRate,equivalentActiveHours:allowanceBytes/activeRate/3600,
  fullDutyBytes:activeRate*month,fullDutyReductionRequired:activeRate/budgetRate};
}
module.exports={estimate};
