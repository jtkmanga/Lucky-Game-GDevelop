'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),{createReport}=require('./soak-windows.cjs');
test('keeps room-turn metrics distinct and does not hide empty windows',()=>{
 const r=createReport();
 for(let i=1;i<=20;i++)r.add({kind:'roll',atMs:350+i,latencyMs:i===20?333:130});
 r.add({kind:'rematch',atMs:300000,latencyMs:465});
 const w=r.snapshot();
 a.equal(w.windows.length,12);
 a.deepEqual(w.windows[0].roll,{n:20,p95UpperMs:150,p99UpperMs:400,maxMs:333});
 a.deepEqual(w.windows[1].rematch,{n:1,p95UpperMs:500,p99UpperMs:500,maxMs:465});
 a.equal(w.windows[11].roll.p95UpperMs,null);
});
test('rejects out-of-scope, impossible, expired and backward samples',()=>{
 const r=createReport();r.add({kind:'roll',atMs:100,latencyMs:28});
 for(const k of [{kind:'__proto__',atMs:130,latencyMs:10},{kind:'roll',atMs:90,latencyMs:10},
  {kind:'roll',atMs:120,latencyMs:121},{kind:'roll',atMs:3600000,latencyMs:20}])a.throws(()=>r.add(k));
});
