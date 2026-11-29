'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {existsSync}=require('node:fs'),path=require('node:path');
const local=path.join(__dirname,'../private-sgsoak-dist');
const runtime=process.env.LUCKY_REHEARSAL_RUNTIME??(existsSync(local)?local:path.join(__dirname,'../../../private-sgsoak-dist'));
const {failureSummary}=require(path.join(runtime,'soak-failure.cjs'));
test('records documented failures and partial-window latency without claiming success',()=>{
 const row=failureSummary({reason:Error('SOAK_UNEXPECTED_STATE'),phase:'rematch',elapsedMs:331000,activeRooms:23,finishes:11,rematches:9,reconnects:3,skips:3,
  coverage:[{index:0,samples:140,completed:1000,failed:0,inFlight:3},{index:1,samples:10,completed:10,failed:1,inFlight:2},{index:2,samples:0,scheduled:0}],
  latency:{windows:[{roll:{n:1000,p95UpperMs:500}},{roll:{n:10,p95UpperMs:750}}]}});
 assert.equal(row.code,'SOAK_UNEXPECTED_STATE');assert.equal(row.phase,'rematch');assert.equal(row.windows.length,2);
 assert.equal(row.windows[1].rolls.p95UpperMs,750);assert.equal(row.windows[1].failed,1);
});
test('arbitrary errors and invalid counters cannot leak to logs',()=>{
 const input={reason:Error('PG password=secret user=123'),phase:'fake-hostname',elapsedMs:-1,activeRooms:999};
 const out=failureSummary(input);assert.equal(out.code,'SOAK_UNKNOWN');assert.equal(out.phase,'unknown');
 assert.equal(out.elapsedMs,null);assert.equal(out.activeRooms,null);assert.doesNotMatch(JSON.stringify(out),/secret|123|hostname/);
});
test('rematch paces one fast win without adding waits for already-eligible sockets',()=>{
 const {rematchDelay}=require(path.join(runtime,'private-runner.cjs'));
 assert.equal(rematchDelay([{lastOutboundAt:80},{lastOutboundAt:30},{},{}],122),108);
 assert.equal(rematchDelay([{lastOutboundAt:80},{lastOutboundAt:30},{},{}],250),0);
});
test('distinguishes a cancelled rematch from silence and server refusal',()=>{
 const {frameFailure}=require(path.join(runtime,'soak-failure.cjs'));
 assert.equal(frameFailure({type:'cancelled'}),'SOAK_MATCH_CANCELLED');
 assert.equal(frameFailure({type:'error',message:'never copy raw msg'}),'SOAK_SERVER_REFUSED');
 assert.equal(frameFailure({type:'state'}),null);
});
