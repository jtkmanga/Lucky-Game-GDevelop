'use strict';
// Planning only: upper bounds for a new isolated test profile, not a runner.
function size(minutes){
 if(![60,360,1440].includes(minutes))throw Error('unsupported planning window');
 const clients=100,rooms=25,listeners=2,services=listeners+1;
 const cadenceSec=5,turnsPerRoom=Math.floor(minutes*60/cadenceSec),activeTurns=rooms*turnsPerRoom;
 const graceMinutes=10,total=services*(minutes+graceMinutes);
 const modeledEgressGB=minutes/60;
 const ceilUsd=doubledMicro=>Math.ceil(doubledMicro/20)/100000;
 return {minutes,clients,rooms,listenerSockets:clients/listeners,cadenceSec,
  activeTurns,postTurnFrames:activeTurns*4,
  maxMissedTurnWavesAt20s:Math.floor(minutes*60/20),
  maxOneListenerReconnectsPerMinute:5,
  modeledEgressGB,
  containerFullUtilizationUsd:ceilUsd(total*(2*463+231)+modeledEgressGB*100000),
  fallbackVmFullUtilizationUsd:ceilUsd(total*3*1157+modeledEgressGB*100000),
  note:'Sizing model only, not invoices or approval. Validate egress bounds and resource caps before provisioning.'};
}
if(require.main===module)console.log(JSON.stringify([60,360,1440].map(size),null,2));
module.exports={size};
