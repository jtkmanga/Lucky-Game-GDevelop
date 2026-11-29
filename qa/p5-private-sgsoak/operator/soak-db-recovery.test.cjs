'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),{watcher}=require('./soak-external-watch.cjs');
const run='7b7a8576-93a3-49c5-8ff2-edbb05018d95',base=Date.parse('2026-11-29T16:41:50Z');
const row=(name,ms,data)=>({timestamp:new Date(base+ms).toISOString(),message:name+' '+JSON.stringify({run,...data})});
const health=(ms,seq,receipts,overdue=0)=>row('SGSOAK_DB_HEALTH',ms,{seq,rooms:25,roomsCreated:228,revisionSum:receipts,receipts,playableRooms:25,formingRooms:0,overdueRooms:overdue,maxOverdueMs:overdue?3000:0});
const e=(ms,seq)=>row('SGSOAK_DB_HEALTH_ERROR',ms,{seq});
const beat=ms=>row('SGSOAK_HEARTBEAT',ms,{elapsedMs:3300000+ms,activeRooms:25,sockets:100,reconnects:25,skips:25});
const sample=(ms,...dbLogs)=>({now:base+ms,runnerLogs:[beat(ms-500)],dbLogs,runnerExited:false});
const build=()=>watcher({run,armedAt:base,deadline:base+30000});
test('observed recovery ~4 s after one miss keeps monitoring',()=>{
 const w=build(),good=health(4100,681,15860),error=e(9128,682);
 a.equal(w(sample(10200,good,error)),'MONITOR');
 a.equal(w(sample(14200,good,error,health(13228,683,15873))),'MONITOR');
});
test('two consecutive misses or no recovery by 12s stop',()=>{
 const good=health(4100,681,15860),error=e(9128,682),w=build();
 a.equal(w(sample(10200,good,error)),'MONITOR');
 a.equal(w(sample(14500,good,error,e(14128,683))),'STOP_DB_READBACK_ERROR');
 a.equal(build()(sample(21200,good,error)),'STOP_DB_READBACK_ERROR');
});
test('no prior success, bad durable state, or hard cutoff are not relaxed',()=>{
 a.equal(build()(sample(10200,e(9128,682))),'STOP_DB_READBACK_ERROR');
 a.equal(build()(sample(10200,health(4100,681,18000),e(9128,682))),'STOP_RECEIPT_CAP');
 a.equal(build()(sample(30000,health(27000,689,16000))),'STOP_HARD_CUTOFF');
});
test('a later healthy row cannot hide a late recovery',()=>{
 const w=build(),good=health(4100,681,15860),error=e(9128,682);
 a.equal(w(sample(10200,good,error)),'MONITOR');
 a.equal(w(sample(23500,error,health(23128,683,15873))),'STOP_DB_READBACK_ERROR');
});
test('coalesced batches cannot hide two consecutive failures',()=>{
 const w=build(),good=health(4100,681,15860);
 a.equal(w(sample(5200,good)),'MONITOR');
 a.equal(w(sample(16000,health(15400,684,15873),e(14128,683),good,e(9128,682))),'STOP_DB_READBACK_ERROR');
});
test('overdue decisions do not depend on how samples are batched',()=>{
 const rows=[health(1000,681,15860,1),health(6000,682,15865,1),health(11000,683,15870,1),health(16000,684,15880)];
 const separate=build();
 a.equal(separate(sample(1500,rows[0])),'MONITOR');
 a.equal(separate(sample(6500,rows[1])),'MONITOR');
 a.equal(separate(sample(11500,rows[2])),'STOP_OVERDUE_ROOM');
 a.equal(build()(sample(16500,...rows.toReversed())),'STOP_OVERDUE_ROOM');
});
test('newest healthy sample cannot erase durable mismatch or receipt cap',()=>{
 const wrong=health(1000,681,15860);
 const payload=JSON.parse(wrong.message.slice('SGSOAK_DB_HEALTH '.length));
 payload.revisionSum--;
 wrong.message='SGSOAK_DB_HEALTH '+JSON.stringify(payload);
 a.equal(build()(sample(6500,wrong,health(6000,682,15865))),'STOP_BAD_DURABLE_STATE');
 a.equal(build()(sample(6500,health(1000,681,18000),health(6000,682,15865))),'STOP_RECEIPT_CAP');
});
