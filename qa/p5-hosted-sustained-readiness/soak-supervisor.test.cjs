'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {fork}=require('node:child_process'),{once}=require('node:events');
const {performance}=require('node:perf_hooks'),path=require('node:path');
const {supervise}=require('./soak-supervisor.cjs');
const {boundProbe}=require('./soak-readback.cjs');
async function child(t,stubborn){
 const c=fork(path.join(__dirname,'soak-test-worker.cjs'),[stubborn?'ignore':'exit'],{stdio:['ignore','ignore','ignore','ipc']});
 t.after(()=>{if(c.exitCode===null&&c.signalCode===null)c.kill('SIGKILL');});
 await once(c,'message');
 return c;
}
const wire=()=>({capturedAt:performance.now(),listeners:[50,50],rooms:25,reconnects:0,badStates:0});
const both=n=>({rooms:25,roomsCreated:25,receipts:n,revisionSum:n});
const fast={activeMs:500,pollMs:8,queryMs:25,quietMs:42,graceMs:65};
test('quiet DB trips actual runner stop while socket telemetry remains fresh',async t=>{
 const c=await child(t,false);
 let n=0;
 const r=await supervise({child:c,durable:()=>{n++;return both(7);},telemetry:wire,config:fast});
 a.equal(r.reason,'STOP_NO_DURABLE_PROGRESS');a.equal(r.lastReceipts,7);a.ok(n>1);
 a.equal(r.childStopped,true);a.equal(r.escalated,false);
});
test('readback and client disagreement stops and confirms SIGKILL for an unresponsive owned runner',async t=>{
 const c=await child(t,true);
 const r=await supervise({child:c,durable:()=>({...both(7),revisionSum:8}),telemetry:wire,config:fast});
 a.equal(r.reason,'STOP_DIVERGENCE');a.equal(r.escalated,true);a.equal(r.exit.signal,'SIGKILL');
});
test('budgeted reconnects and query timeout stop for different reasons',async t=>{
 const c=await child(t,false);
 const r=await supervise({child:c,durable:()=>both(0),telemetry:()=>({...wire(),reconnects:300}),config:fast});
 a.equal(r.reason,'STOP_CAP_REACHED');
 const d=await child(t,false);
 const w=await supervise({child:d,durable:()=>new Promise(()=>{}),telemetry:wire,config:fast});
 a.equal(w.reason,'STOP_SAMPLE_UNAVAILABLE');
});
test('outer elapsed wall bound wins even with an outstanding sample',async t=>{
 const c=await child(t,false);
 const r=await supervise({child:c,durable:()=>new Promise(()=>{}),telemetry:wire,config:{...fast,activeMs:12}});
 a.equal(r.reason,'STOP_TIME_COMPLETE');a.equal(r.checks,0);a.equal(r.childStopped,true);
});
test('rejects regressions and binds independent query to the exact run',async t=>{
 const c=await child(t,false);
 let n=2;
 const r=await supervise({child:c,durable:()=>both(n--),telemetry:wire,config:fast});
 a.equal(r.reason,'STOP_COUNTER_REGRESSION');
 const run='af3908b0-c3e5-4dbb-9160-e5a5e0962b3a';
 let seen;
 const probe=boundProbe({query:(sql,p)=>{seen=p;return {rows:[both(1)]};}},run);
 a.deepEqual(await probe(),both(1));a.deepEqual(seen,[run]);
 await a.rejects(boundProbe({query:()=>({rows:[]})},run),/scope mismatch/);
});
test('continued writes in other rooms do not mask an overdue room',async t=>{
 const c=await child(t,false);let i=0;
 const r=await supervise({child:c,durable:()=>({...both(++i),playableRooms:24,formingRooms:1,overdueRooms:1,maxOverdueMs:2700}),
  telemetry:wire,config:{...fast,requireRoomHealth:true}});
 a.equal(r.reason,'STOP_OVERDUE_ROOM');a.equal(i,3);a.equal(r.childStopped,true);
});
test('forming and a transient overdue observation do not stop ordinary progress',async t=>{
 const c=await child(t,false);let i=0;
 const r=await supervise({child:c,durable:()=>{
  const n=++i,overdue=n===2||n===4;
  return {...both(n),playableRooms:24,formingRooms:1,overdueRooms:overdue?1:0,maxOverdueMs:overdue?2700:0};
 },telemetry:wire,config:{...fast,activeMs:150,requireRoomHealth:true}});
 a.equal(r.reason,'STOP_TIME_COMPLETE');a.ok(i>=4);
});
