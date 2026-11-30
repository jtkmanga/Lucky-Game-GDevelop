'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {evaluate}=require('./accept-hour.cjs');
function fixture(){
 const run='e9788015-13e4-4fa7-b261-7545a96ef6ed';
 const coverage=Array.from({length:12},(_,index)=>({index,samples:149,scheduled:1300,completed:1300,failed:0,inFlight:0,minUnplannedOpenSockets:100,minActiveRooms:24}));
 const windows=coverage.map(({index})=>({index,roll:{n:index===11?1297:1300,p95UpperMs:400,p99UpperMs:500,maxMs:430},
  resume:{n:index===11?3:2,p95UpperMs:50,p99UpperMs:75,maxMs:65},
  skip:{n:index===11?3:2,p95UpperMs:400,p99UpperMs:500,maxMs:430}}));
 const metric=['CPU_USAGE','MEMORY_USAGE_GB','NETWORK_TX_GB'].map(measurement=>({measurement,sampleCount:61,max:0.16}));
 return {run,runner:{run,durationMs:3600000,attempts:100,initialRooms:25,finishes:120,rematches:119,reconnects:25,skips:25,coverage,latency:{minutesPerWindow:5,totals:{roll:15597,resume:25,skip:25},windows}},
  db:{run,roster:100,roomsTotal:144,roomsFinished:120,wins:120,winPoints:1200,rolls:15600,timeouts:33,timeoutsAfterTarget:8,receipts:15633,revisionSum:15633,receiptBudgetUsed:15633},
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
test('reconciles cumulative latency across window boundaries and final drain',()=>{
 const d=fixture(),{windows,totals}=d.runner.latency;
 windows[0].roll.n-=25;
 windows[1].roll.n+=25;
 windows[11].roll.n-=22;totals.roll-=22;
 a.equal(evaluate(d).status,'ACCEPTED');
 windows[11].roll.n--;totals.roll--;
 a.deepEqual(evaluate(d).missing,['latency_twelve_windows']);
});
test('rejects sparse, delayed and early observations that totals alone cannot catch',()=>{
 for(const mutate of [
  (rows,totals)=>{for(const w of rows)w.roll.n=1;totals.roll=12;},
  rows=>{rows[0].roll.n-=1299;rows[11].roll.n+=1299;},
  rows=>{rows[0].roll.n++;rows[1].roll.n--;},
 ]){
  const d=fixture(),{windows,totals}=d.runner.latency;
  mutate(windows,totals);
  a.deepEqual(evaluate(d).missing,['latency_twelve_windows']);
 }
});
test('requires real histogram bounds with the actual overflow convention',()=>{
 for(const [p95UpperMs,p99UpperMs,maxMs,ok] of [
  [400,500,430,true],[45000,47001,47001,true],[25,25,0,true],
  [1000000,2000000,1,false],[400,430,430,false],[400,500,400,false],
  [45000,46000,47001,false],[400,45000,430,false],
 ]){
  const d=fixture();
  Object.assign(d.runner.latency.windows[0].roll,{p95UpperMs,p99UpperMs,maxMs});
  a.equal(evaluate(d).status,ok?'ACCEPTED':'NOT_ACCEPTED');
 }
});

test('requires actual planned reconnect/skip samples and independent in-play timeout count',()=>{
 const noSamples=fixture();for(const w of noSamples.runner.latency.windows){
  w.resume=w.skip={n:0,p95UpperMs:null,p99UpperMs:null,maxMs:null};
 }
 a.deepEqual(evaluate(noSamples).missing,['planned_fault_latency_samples']);
 const tailOnly=fixture();tailOnly.db.timeoutsAfterTarget=33;
 a.deepEqual(evaluate(tailOnly).missing,['independent_in_play_timeout_count']);
 const absent=fixture();delete absent.db.timeoutsAfterTarget;
 a.deepEqual(evaluate(absent).missing,['independent_in_play_timeout_count']);
});
test('permits fault observations on opposite sides of a window boundary but rejects time reversal',()=>{
 const d=fixture(),w=d.runner.latency.windows;
 w[0].skip.n--;w[1].skip.n++;
 a.equal(evaluate(d).status,'ACCEPTED');
 w[0].skip.n+=2;w[1].skip.n-=2;
 a.deepEqual(evaluate(d).missing,['planned_fault_latency_samples']);
});
