'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {shouldCheck}=require('./narrow-profile/runtime/backend/railway/ready-admission.cjs');
const {encode,decode}=require('./delta/turn-wire.cjs');
const base={current:true,forming:false,gap:false,errors:0,knownOwner:'proven',seat:2,actor:2,deadline:22000,revision:45n,now:5000,lastDbAt:3800,clockNow:4000,offeredHintMs:1500,proofUntil:4900};
test('expired hint may use existing database check only for eligible current actor',()=>{
 assert.equal(shouldCheck(base),true);
 for(const mutate of [{offeredHintMs:0},{proofUntil:4499},{proofUntil:5001},{current:false},{forming:true},{gap:true},{errors:1},{knownOwner:null},{seat:1},{seat:5,actor:5},
   {revision:-1n},{deadline:4000},{now:8801},{lastDbAt:5001},{lastDbAt:-Infinity}])
  assert.equal(shouldCheck({...base,...mutate}),false);
});
test('delta does not rewrite old history or board, wrong baseline is rejected',()=>{
 const previous={map:1,board:{id:1},events:['old'],over:false,current:3};
 const state={...previous,current:0,events:['old','new']};
 const envelope=encode(previous,state);
 assert.deepEqual(decode(previous,envelope),state);
 assert.equal(decode({...previous,events:[]},envelope),null);
 assert.equal(encode(previous,{...state,events:['changed','new']}),null);
 assert.equal(encode(previous,{...state,board:{id:2}}),null);
});
test('actual IPC publisher emits a compact delta only after caller supplies prior state',()=>{
 const {randomUUID}=require('node:crypto');
 const p=require('./profile/runtime/backend/railway/private-peer-projection.cjs');
 const previous={map:1,board:{id:1},events:['old'.repeat(2000)],over:false,current:3};
 const next={...previous,events:[...previous.events,'new'],current:0};
 const room={mode:'free',id:randomUUID(),leaseEpoch:1,revision:2,deadline:12345,game:next};
 const owner=randomUUID();
 let row;const send=v=>{row=v;return true};
 assert.equal(p.publish(send,room,{type:'timeout'},owner),false);
 assert.equal(p.publish(send,room,{type:'timeout'},owner,previous),true);
 assert.equal(row.op,'peerTurnDelta');assert.equal(p.acceptFromChild(row,owner),true);
 assert.equal(p.acceptFromChild(row,randomUUID()),false);
 assert.deepEqual(p.reconstruct(row,previous),next);
 assert.equal(p.reconstruct(row,{...previous,events:[]}),null);
 assert.equal(p.decision(row,{owner,roomId:room.id,revision:0n,epoch:1n}),'repair');
 assert.equal(p.decision(row,{owner,roomId:room.id,revision:1n,epoch:1n}),'apply');
 assert.equal(p.decision(row,{owner,roomId:room.id,revision:2n,epoch:1n}),'ignore');
});
