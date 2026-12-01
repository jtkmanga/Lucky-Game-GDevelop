'use strict';
const {test}=require('node:test'), a=require('node:assert/strict');
const {compare}=require('./model.cjs');
const facts={legacyReceipts:17351,legacyRooms:250,legacyRoster:100,reconnects:25,tailTimeouts:34};
test('1K rejects the historical cap even with play bounded to 60 minutes',()=>{
 const x=compare(facts);
 a.deepEqual(x.blockers,['ACTIVE_ROOM_CAP','LIFETIME_ROOM_CAP','RECEIPT_CAP']);
 a.equal(x.activeRooms,250);
 a.equal(x.scenarios.historicalProjectReceipts,173510);
 a.equal(x.scenarios.referenceReceiptsAtFixedCadence,180500);
 a.equal(x.scenarios.observedScaledShutdownReceipts,340);
 a.equal(x.hostedAuthorization,false);
});
test('100-seat arithmetic is not equivalent to the observed closed-loop workload or authorization',()=>{
 const x=compare({...facts,slots:100});
 a.equal(x.scenarios.historicalProjectReceipts,17351);
 a.equal(x.scenarios.fixedCadenceRollOpportunities,18000);
 a.equal(x.scenarios.referenceReceiptsAtFixedCadence,18050);
 a.deepEqual(x.blockers,['RECEIPT_CAP']);
});
test('reject unsupported inputs instead of rounding seats, phases or projection factors',()=>{
 for(const input of [{slots:999},{legacyRoster:0},{rollPeriod:7},{tailTimeouts:Infinity}])
  a.throws(()=>compare({...facts,...input}),/Not a complete Free4 projection/);
});
