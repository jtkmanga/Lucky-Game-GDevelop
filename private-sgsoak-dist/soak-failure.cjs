'use strict';
// Report only known runner failure codes, never exception strings, stack traces,
// hostnames, player identities, tickets, or configuration.
const allowed=new Set([
 'SOAK_CONNECTIVITY_LOSS','SOAK_SERVER_REFUSED','SOAK_MATCH_CANCELLED','SOAK_INBOX_OVERFLOW',
 'SOAK_SOCKET_CLOSED','SOAK_SOCKET_ERROR','SOAK_BAD_FRAME','SOAK_UNEXPECTED_STATE',
 'SOAK_STATE_TIMEOUT','SOAK_STATE_DIVERGENCE','SOAK_BAD_INITIAL','SOAK_PARTIAL_ROOM',
 'SOAK_ACTOR','SOAK_ROLL_DIVERGENCE','SOAK_TURN_DIVERGENCE','SOAK_WIN_DIVERGENCE',
 'SOAK_TURN_ORDER','SOAK_RECONNECT_CLOSE','SOAK_RESUME_DIVERGENCE',
 'SOAK_TIMEOUT_DIVERGENCE','SOAK_TIMEOUT_EARLY_LOCAL','SOAK_REMATCH_GROUP','SOAK_BOOT_DEADLINE','SOAK_ROOM_COUNT',
 'SOAK_INTAKE_TOO_SHORT','SOAK_TELEMETRY','SOAK_DRAIN_DEADLINE',
]);
const phases=new Set(['opening','initial-join','play','roll','rematch','resume','timeout','drain']);
const nat=(v,max)=>Number.isSafeInteger(v)&&v>=0&&v<=max?v:null;
function frameFailure(p){
 if(!p||typeof p.type!=='string')return 'SOAK_BAD_FRAME';
 if(p.type==='error')return 'SOAK_SERVER_REFUSED';
 if(p.type==='cancelled')return 'SOAK_MATCH_CANCELLED';
 return null;
}
function failureSummary({reason,phase,elapsedMs,sinceDispatchMs,activeRooms,finishes,rematches,pendingRematches,reconnects,skips,coverage,latency}){
 const code=typeof reason?.message==='string'&&allowed.has(reason.message)?reason.message:
   reason?.message==='invalid bounded soak sample'?'SOAK_LATENCY_SAMPLE_REJECTED':
   reason?.message==='soak runner window too short'?'SOAK_WINDOW_TOO_SHORT':'SOAK_UNKNOWN';
 const observed=Array.isArray(coverage)?coverage.filter(x=>x.samples>0||x.scheduled>0):[];
 return {code,phase:phases.has(phase)?phase:'unknown',elapsedMs:nat(elapsedMs,3613000),sinceDispatchMs:nat(sinceDispatchMs,3613000),pendingRematches:nat(pendingRematches,25),
  activeRooms:nat(activeRooms,25),finishes:nat(finishes,500),rematches:nat(rematches,500),
  reconnects:nat(reconnects,25),skips:nat(skips,25),windows:observed.map(w=>({
    i:w.index,samples:w.samples,completed:w.completed,failed:w.failed,inFlight:w.inFlight,
    rolls:latency?.windows?.[w.index]?.roll??null
  }))};
}
module.exports={failureSummary,frameFailure};
