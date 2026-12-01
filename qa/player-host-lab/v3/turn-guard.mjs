// Offline planner, NOT a provider spending cap or a distributed quota manager.
// Billing counters can be delayed. Keep already-issued reservations pessimistic.
const bytes=x=>Number.isSafeInteger(x)&&x>=0;
export function turnPlan({enabled=false, quotaBytes, monthlySafetyBytes, accountUsageBytes,
  pendingBytes, proposedBytes, measuredAt, now, ttlMs}){
 if(!enabled)return {route:'wss',reason:'turn-disabled'};
 if(![quotaBytes,monthlySafetyBytes,accountUsageBytes,pendingBytes,proposedBytes,measuredAt,now,ttlMs].every(bytes)
   ||quotaBytes===0||monthlySafetyBytes>=quotaBytes||ttlMs===0||ttlMs>600000||proposedBytes===0)
   return {route:'wss',reason:'unknown-or-invalid'};
 if(measuredAt>now||now-measuredAt>60000)return {route:'wss',reason:'stale-account-meter'};
 const ceiling=quotaBytes-monthlySafetyBytes;
 if(accountUsageBytes>=ceiling||pendingBytes>=ceiling-accountUsageBytes||
   proposedBytes>ceiling-accountUsageBytes-pendingBytes)return {route:'wss',reason:'no-safe-headroom'};
 return {route:'turn-eligible',bytesToReserve:proposedBytes};
}
