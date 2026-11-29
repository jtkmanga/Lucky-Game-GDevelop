'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {evaluate}=require('./accept-hour.cjs');
function fixture(){
 const run='e9788015-13e4-4fa7-b261-7545a96ef6ed';
 const coverage=Array.from({length:12},(_,index)=>({index,samples:149,scheduled:1300,completed:1300,failed:0,inFlight:0,minUnplannedOpenSockets:100,minActiveRooms:24}));
 const windows=coverage.map(({index})=>({index,roll:{n:index===11?1297:1300,p95UpperMs:400,p99UpperMs:500,maxMs:430}}));
 const metric=['CPU_USAGE','MEMORY_USAGE_GB','NETWORK_TX_GB'].map(measurement=>({measurement,sampleCount:61,max:0.16}));
 return {run,runner:{run,durationMs:3600000,attempts:100,initialRooms:25,finishes:120,rematches:119,reconnects:25,skips:25,coverage,latency:{minutesPerWindow:5,totals:{roll:15597},windows}},
  db:{run,roster:100,roomsTotal:144,roomsFinished:120,wins:120,winPoints:1200,rolls:15600,timeouts:33,receipts:15633,revisionSum:15633,receiptBudgetUsed:15633},
  serviceMetrics:{a:metric,b:metric,runner:metric},usageUsd:0.10,approvedUsd:0.50,cleanup:{removed:3,verifiedReads:2,tokenRevoked:true,qaEnvironmentRemoved:true,schemas:0,roles:0,sessions:0,elapsedMs:3970000}};
}
test('requires full hosted-quality evidence and does not count cleanup timeout as planned',()=>{
 const out=evaluate(fixture());a.deepEqual(out,{status:'ACCEPTED',missing:[],completedRolls:15600,timeoutsBeyondPlanned:8});
});
test('never accepts a terminal flag with a missing time window or incomplete cleanup',()=>{
 const d=fixture();d.runner.coverage[3].samples=6;d.cleanup.roles=2;d.usageUsd=0.501;
 const out=evaluate(d);a.equal(out.status,'NOT_ACCEPTED');a.deepEqual(out.missing,['coverage_all_twelve_windows','cost_within_approval','complete_cleanup_in_70m']);
});
test('rejects dashboard-only, partial-duration and inconsistent award evidence',()=>{
 a.equal(evaluate({usageUsd:0,approvedUsd:0.5}).status,'NOT_ACCEPTED');
 const d=fixture();d.runner.durationMs=330087;d.db.winPoints--;d.db.run='unrelated';
 const out=evaluate(d);a.ok(out.missing.includes('run_identity'));a.ok(out.missing.includes('full_hour_100_25'));a.ok(out.missing.includes('independent_db_reconciliation'));
});
