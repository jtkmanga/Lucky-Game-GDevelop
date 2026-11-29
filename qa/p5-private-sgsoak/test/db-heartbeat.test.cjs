'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const root=require('node:path').resolve(__dirname,'../private-sgsoak-dist');
const alt=require('node:path').resolve(__dirname,'../../../private-sgsoak-dist');
const {heartbeat}=require((require('node:fs').existsSync(root)?root:alt)+'/soak-db-heartbeat.cjs');
test('logs only scoped counters and a safe probe error, then stops emitting',async()=>{
 const run=randomUUID(), logs=[];let calls=0;
 const m=heartbeat({run,intake:Date.now()+30000,emit:x=>logs.push(x),pool:{async query(sql,p){
  a.ok(sql.includes('overdueRooms'));a.deepEqual(p,[run]);
  if(++calls>1)throw Error('private error must not leak');
  return {rows:[{overdueRooms:1,maxOverdueMs:2800,receipts:15}]};
 }}});
 await m.sample();await m.sample();m.close();await m.sample();
 a.equal(logs.length,2);a.equal(calls,2);
 a.deepEqual(JSON.parse(logs[0].split(' ')[1]),{run,seq:1,overdueRooms:1,maxOverdueMs:2800,receipts:15});
 a.deepEqual(JSON.parse(logs[1].split(' ')[1]),{run,seq:2});
});
