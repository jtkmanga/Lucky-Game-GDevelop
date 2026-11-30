'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const root=require('node:path').resolve(process.env.LUCKY_REHEARSAL_RUNTIME??require('node:path').join(__dirname,'../../../private-sgsoak-dist'));
const {skipLateness}=require(root+'/private-runner.cjs');
const {failureSummary}=require(root+'/soak-failure.cjs');
test('valid timeout compares only same-clock monotonic values, independent of packet epoch',()=>{
 const valid={dispatch:9123.125,received:29191.125,oldDeadlineOnOtherHost:1796000319820,runnerWallAtPacket:1796000319768};
 a.ok(valid.runnerWallAtPacket<valid.oldDeadlineOnOtherHost,'old wall check would reject');
 a.equal(skipLateness(valid.dispatch,valid.received),68);
 a.equal(skipLateness(valid.dispatch,valid.dispatch+19998),0);
});
test('a timeout outside two milliseconds of quantization still fails closed',()=>{
 for(const [sent,received] of [[0,19997],[0,12000],[-1,20000],[NaN,20000],[0,Infinity]]){
  a.throws(()=>skipLateness(sent,received),/^Error: SOAK_TIMEOUT_EARLY_LOCAL$/);
 }
 a.equal(failureSummary({reason:Error('SOAK_TIMEOUT_EARLY_LOCAL')}).code,'SOAK_TIMEOUT_EARLY_LOCAL');
});
