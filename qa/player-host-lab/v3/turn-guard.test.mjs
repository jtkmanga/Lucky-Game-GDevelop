import {test} from 'node:test';
import assert from 'node:assert/strict';
import {turnPlan} from './turn-guard.mjs';
const q={enabled:true,quotaBytes:1000,monthlySafetyBytes:300,accountUsageBytes:600,pendingBytes:60,proposedBytes:40,measuredAt:10000,now:10001,ttlMs:300000};
test('does not issue eligibility without explicit opt-in, known all-account usage and recent meter',()=>{
 assert.equal(turnPlan({...q,enabled:false}).route,'wss');
 assert.equal(turnPlan({...q,accountUsageBytes:undefined}).route,'wss');
 assert.equal(turnPlan({...q,now:80001}).route,'wss');
 assert.equal(turnPlan({...q,ttlMs:600001}).route,'wss');
 assert.equal(turnPlan({...q,measuredAt:12000}).route,'wss');
});
test('all-account usage, reservations and proposed allocation must fit below 70% ceiling',()=>{
 assert.deepEqual(turnPlan(q),{route:'turn-eligible',bytesToReserve:40});
 for(const key of ['accountUsageBytes','pendingBytes','proposedBytes'])
   assert.deepEqual(turnPlan({...q,[key]:q[key]+1}),{route:'wss',reason:'no-safe-headroom'});
 assert.equal(turnPlan({...q,pendingBytes:-1}).route,'wss');
});
