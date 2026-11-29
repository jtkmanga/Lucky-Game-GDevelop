'use strict';
// Offline policy, not a deployed watchdog. The supervisor, not the
// traffic runner, must supply the monotonic clock and verified counters.
const LIMITS=Object.freeze({activeMs:3_600_000,sampleMaxAgeMs:30_000,maxReconnects:300,
 maxListeners:2,maxEach:50,maxRooms:25,maxTotalRooms:18025,maxReceipts:18000});
function decide({elapsedMs,ageMs,listeners,rooms,roomsCreated,receipts,reconnects,badStates,paused=false}={}){
 const nat=n=>Number.isSafeInteger(n)&&n>=0;
 if(![elapsedMs,ageMs,rooms,roomsCreated,receipts,reconnects,badStates].every(nat)||
 !Array.isArray(listeners)||listeners.length!==LIMITS.maxListeners||!listeners.every(nat)||
 rooms>roomsCreated||typeof paused!=='boolean')return 'STOP_INVALID_MEASUREMENT';
 if(paused)return 'STOP_OPERATOR';
 if(badStates)return 'STOP_DIVERGENCE';
 if(listeners.some(n=>n>LIMITS.maxEach)||rooms>LIMITS.maxRooms||
 roomsCreated>=LIMITS.maxTotalRooms||receipts>=LIMITS.maxReceipts||reconnects>=LIMITS.maxReconnects)
  return 'STOP_CAP_REACHED';
 if(ageMs>LIMITS.sampleMaxAgeMs)return 'STOP_STALE_MEASUREMENT';
 if(elapsedMs>=LIMITS.activeMs)return 'STOP_TIME_COMPLETE';
 return 'CONTINUE';
}
module.exports={decide,LIMITS};
