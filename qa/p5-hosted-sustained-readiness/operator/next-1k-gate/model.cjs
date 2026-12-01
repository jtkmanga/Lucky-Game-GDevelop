'use strict';
// Evidence projection only. It has no network, deployment or write capability.
function compare({slots=1000,minutes=60,rollPeriod=5,legacyReceipts,legacyRooms,legacyRoster,
    reconnects,tailTimeouts,oldReceiptCap=18000,oldLifetimeCap=500,oldActiveCap=25}){
 const inputs=[slots,minutes,rollPeriod,legacyReceipts,legacyRooms,legacyRoster,reconnects,
 tailTimeouts,oldReceiptCap,oldLifetimeCap,oldActiveCap];
 if(inputs.some(n=>!Number.isSafeInteger(n)||n<1)||slots%4||slots%legacyRoster||
    (60*minutes)%rollPeriod)throw Error('Not a complete Free4 projection');
 const factor=slots/legacyRoster,activeRooms=slots/4,steadyRolls=activeRooms*60*minutes/rollPeriod;
 const scenarios={historicalProjectReceipts:legacyReceipts*factor,historicalProjectRooms:legacyRooms*factor,
  fixedCadenceRollOpportunities:steadyRolls,scaledPlannedReconnects:reconnects*factor,
  shutdownOneTimeoutPerActiveRoomModel:activeRooms,
  referenceReceiptsAtFixedCadence:steadyRolls+reconnects*factor+activeRooms,
  observedScaledShutdownReceipts:tailTimeouts*factor};
 const blockers=[];
 if(activeRooms>oldActiveCap)blockers.push('ACTIVE_ROOM_CAP');
 if(scenarios.historicalProjectRooms>oldLifetimeCap)blockers.push('LIFETIME_ROOM_CAP');
 if(Math.max(scenarios.historicalProjectReceipts,scenarios.referenceReceiptsAtFixedCadence)>oldReceiptCap)
  blockers.push('RECEIPT_CAP');
 return {slots,activeRooms,minutes,factor,scenarios,blockers,hostedAuthorization:false};
}
module.exports={compare};
if(require.main===module){
 const raw=require(require('node:path').resolve(process.argv[2])),v=raw.input,db=v.db,runner=v.runner;
 if(runner.durationMs!==3600000||db.receipts!==db.revisionSum||db.receipts!==db.rolls+db.timeouts||
  runner.initialRooms+runner.rematches!==db.roomsTotal||runner.coverage.length!==12)
  throw Error('Unexpected 100-seat source evidence');
 console.log(JSON.stringify(compare({legacyReceipts:db.receipts,legacyRooms:db.roomsTotal,
  legacyRoster:db.roster,reconnects:runner.reconnects,tailTimeouts:db.timeoutsAfterTarget}),null,2));
}
