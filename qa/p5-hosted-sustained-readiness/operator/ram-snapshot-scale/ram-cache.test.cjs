'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),{createSnapshotCache}=require('./ram-cache.cjs');
test('four requests share one durable read without borrowing membership',async()=>{
 let reads=0; const current=room=>({room,epoch:1,revision:2});
 const x=createSnapshotCache({maxRooms:2,maxPending:2,ttlMs:100,authorized:id=>id==='seat',current,
  load:async f=>{reads++;return {...f,source:'durable-read'}}});
 const rows=await Promise.all(Array.from({length:4},()=>x.get('seat','r')));
 a.equal(reads,1);a.equal(rows[0],rows[3]);await a.rejects(x.get('outsider','r'),/membership/);
});
test('lease changes and revoked memberships fence in-flight delivery',async()=>{
 let epoch=1,open=true,release;
 const gate=new Promise(r=>{release=r});
 const current=room=>({room,epoch,revision:3});
 const x=createSnapshotCache({maxRooms:2,maxPending:2,ttlMs:100,authorized:()=>open,current,
  load:async f=>{await gate;return {...f,source:'durable-read'};}});
 const a1=x.get('seat','r');epoch=2;open=false;release();
 await a.rejects(a1,/fence changed|no longer authorized/);a.equal(x.sizes().rooms,0);
});
test('bounded eviction, expiry and a non-durable source cannot be used',async()=>{
 let t=0,reads=0;
 const x=createSnapshotCache({maxRooms:1,maxPending:1,ttlMs:100,clock:()=>t,authorized:()=>true,current:room=>({room,epoch:1,revision:0}),
  load:async f=>{reads++;return {...f,source:f.room==='bad'?'peer-unverified':'durable-read'};}});
 await x.get('s','a');await x.get('s','a');a.equal(reads,1);
 t=101;await x.get('s','a');a.equal(reads,2);await x.get('s','b');
 a.equal(x.sizes().rooms,1);await a.rejects(x.get('s','bad'),/fence changed/);
});
test('10k synthetic cache reads across 2500 rooms use 2500 loaders in bounded waves',async()=>{
 let reads=0; const x=createSnapshotCache({maxRooms:2500,maxPending:50,ttlMs:1000,authorized:(uid,r)=>uid.split(':')[0]===r,
  current:room=>({room,epoch:1,revision:7}),load:async f=>{reads++;return {...f,source:'durable-read'};}});
 for(let i=0;i<2500;i+=50){
  const batch=Array.from({length:200},(_,j)=>{
   const r=String(i+Math.floor(j/4));return x.get(r+':'+j%4,r);
  });
  a.equal(x.sizes().pending,50);await Promise.all(batch);
 }
 a.equal(reads,2500);a.deepEqual(x.sizes(),{rooms:2500,pending:0});
});
test('snapshot bytes are bounded and a caller cannot alter the shared state',async()=>{
 const x=createSnapshotCache({maxRooms:2,maxPending:1,ttlMs:50,maxSnapshotBytes:130,authorized:()=>true,
  current:room=>({room,epoch:1,revision:2}),
  load:async f=>({...f,source:'durable-read',game:{points:10,pad:f.room==='large'?'x'.repeat(150):''}})});
 const view=await x.get('s','small');
 a.throws(()=>{view.game.points=900;},TypeError);
 a.equal((await x.get('s','small')).game.points,10);
 await a.rejects(x.get('s','large'),/size limit/);
});
