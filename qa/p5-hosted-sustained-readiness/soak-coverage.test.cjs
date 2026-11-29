'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),{coverage}=require('./soak-coverage.cjs');
test('failures and incomplete actions stay visible in the original time window',()=>{
 const c=coverage(),done=c.scheduleRoll(299990),failed=c.scheduleRoll(299991);
 c.scheduleRoll(299992);done('completed',300020);failed('failed',300025);
 const [x,y]=c.snapshot();a.deepEqual([x.scheduled,x.completed,x.failed,x.inFlight],[3,1,1,1]);
 a.deepEqual([y.scheduled,y.completed,y.failed,y.inFlight],[0,0,0,0]);
 a.throws(()=>done('completed',300026));
});
test('reports raw connection floor, planned reconnect dips separately, and missing sample windows',()=>{
 const c=coverage();
 c.observe({atMs:100,openSockets:98,activeRooms:25,plannedReconnects:2});
 c.observe({atMs:120,openSockets:99,activeRooms:24});
 const [x,y]=c.snapshot();
 a.deepEqual([x.samples,x.minOpenSockets,x.minUnplannedOpenSockets,x.minActiveRooms,x.plannedReconnectSamples],[2,98,99,24,1]);
 a.equal(y.minOpenSockets,null);
 a.throws(()=>c.observe({atMs:125,openSockets:100,activeRooms:25,plannedReconnects:1}));
});
