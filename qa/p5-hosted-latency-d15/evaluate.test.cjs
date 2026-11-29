'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {evaluate,SHA,SINGAPORE_SHA}=require('./evaluate.cjs');
const good=()=>({
 sha:SHA, clients:[0,1,2,3].map(seat=>({seat,join:[seat*100,seat*100+40],
   preparing:[900,1000],state:[2200+seat*100,2400+seat*100]})),
 deliveries:[0,1,2,3].map(seat=>({seat,listener:seat%2?'B':'A',revision:0,event:'start'})),
 logWindowComplete:true,lockTimeouts:0,authFailures:0,roomStateAgrees:true,receiptCheck:true,
 cleanupVerified:true,withinApprovedWindow:true
});
test('gives conservative time range and one-room verdict',()=>{
 const v=evaluate(good()); assert.equal(v.verdict,'PASS_ONE_ROOM');
 assert.deepEqual(v.timing.fourthToAllMs,[2160,2400]);
 assert.deepEqual(v.timing.bySeat[0].joinToPreparingMs,[860,1000]);
 assert.deepEqual(v.timing.bySeat[0].preparingToStateMs,[1200,1500]);
});
test('detects confirmed time over target',()=>{
 const f=good(); f.clients[3].state=[10800,10900];
 assert.equal(evaluate(f).verdict,'NO_GO'); assert.ok(evaluate(f).flags.includes('MATCH_TOO_SLOW'));
});
test('treats timeout with a censored lower bound over target as no-go',()=>{
 const f=good(); f.clients[3].state=[10400,null]; assert.equal(evaluate(f).verdict,'NO_GO');
});
test('treats timing interval crossing target or broad observation gaps as inconclusive',()=>{
 const f=good(); f.clients[3].state=[10100,10600]; assert.equal(evaluate(f).verdict,'INCONCLUSIVE');
 f.clients[3].state=[2100,3200]; assert.equal(evaluate(f).verdict,'INCONCLUSIVE');
});
test('does not claim a clean zero or distribution when evidence is incomplete',()=>{
 const f=good(); f.logWindowComplete=false; assert.equal(evaluate(f).verdict,'INCONCLUSIVE');
 f.logWindowComplete=true; f.deliveries[0].listener='B'; assert.equal(evaluate(f).verdict,'INCONCLUSIVE');
 f.deliveries.pop(); assert.equal(evaluate(f).verdict,'INCONCLUSIVE');
});
test('fails on DB errors, rollback/cleanup, elapsed window or state and receipts',()=>{
 for(const [k,v] of Object.entries({lockTimeouts:1,authFailures:1,cleanupVerified:false,
   withinApprovedWindow:false,roomStateAgrees:false,receiptCheck:false})){
   const f=good(); f[k]=v; assert.equal(evaluate(f).verdict,'NO_GO',k);
 }
});
test('rejects reused seats, wrong candidate, extra fields and rejoin records',()=>{
 for(const mutate of [f=>f.clients[2].seat=1,f=>f.sha='c2227732',f=>f.token='placeholder',
   f=>f.deliveries[2].seat=1,f=>f.deliveries[2].event='resume',f=>f.clients[0].state=[5,1]]){
   const f=good(); mutate(f); assert.deepEqual(evaluate(f),{verdict:'INVALID_EVIDENCE'});
 }
});
test('does not invent latency for a preparing state that was not observed',()=>{
 const f=good(); f.clients[0].preparing=null; const v=evaluate(f);
 assert.equal(v.verdict,'PASS_ONE_ROOM'); assert.equal(v.timing.bySeat[0].preparingToStateMs,null);
});

const sg = () => ({...good(),sha:SINGAPORE_SHA});
const runSG = f => evaluate(f,'singapore-free4');
test('Singapore profile accepts balanced and skewed starts, including listener alias swap',()=>{
 const f=sg(); assert.equal(runSG(f).topology,'2+2');
 f.deliveries[0].listener='B';
 for (let i=0;i<2;i++){
  const v=runSG(f); assert.equal(v.topology,'1+3');
  assert.equal(v.timingVerdict,'PASS'); assert.equal(v.verdict,'PASS_ONE_ROOM');
  f.deliveries.forEach(d=>d.listener=d.listener==='A'?'B':'A');
 }
});
test('timing can pass without evidence for a second replica or complete logs',()=>{
 const f=sg(); f.deliveries.forEach(d=>d.listener='A');
 let v=runSG(f); assert.equal(v.topology,'4+0'); assert.equal(v.timingVerdict,'PASS');
 assert.equal(v.verdict,'INCONCLUSIVE');
 f.deliveries.pop(); assert.equal(runSG(f).topology,'unknown');
 f.deliveries=sg().deliveries; f.logWindowComplete=false;
 assert.equal(runSG(f).verdict,'INCONCLUSIVE');
});
test('timing violation stays a no-go independently of topology',()=>{
 const f=sg(); f.clients[3].state=[10800,10900];
 let v=runSG(f); assert.equal(v.timingVerdict,'NO_GO'); assert.equal(v.verdict,'NO_GO');
 f.clients[3].state=[10100,10600]; assert.equal(runSG(f).timingVerdict,'INCONCLUSIVE');
 f.clients[3].state=[2500,2900]; f.cleanupVerified=false;
 assert.equal(runSG(f).verdict,'NO_GO');
});
test('profiles require exact distinct candidates and reject unknown modes',()=>{
 assert.equal(runSG(good()).verdict,'INVALID_EVIDENCE');
 assert.equal(evaluate(sg()).verdict,'INVALID_EVIDENCE');
 assert.equal(evaluate(sg(),'custom').verdict,'INVALID_EVIDENCE');
});
