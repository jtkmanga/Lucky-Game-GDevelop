'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createRoomLeaseStore}=require('./trace-profile/runtime/backend/supabase/room-lease-store.cjs');
const args={roomId:randomUUID(),ownerId:randomUUID(),leaseEpoch:1,expectedRevision:1,
 game:{over:false},turnWindowMs:20000,awards:[],
 receipt:{type:'timeout',actorIndex:1,dice:null,outcome:{}}};
test('checkout deadline is classified, with no query or turn replay',async()=>{
 let attempted=0;
 const error=Object.assign(Error('forced local checkout timeout'),{code:'57014'});
 const s=createRoomLeaseStore({query:assert.fail,connect:async()=>{attempted++;throw error;}});
 await assert.rejects(s.commitFencedTurn(args),e=>e===error&&e.qaStage==='checkout'&&e.code==='57014'&&Number.isInteger(e.qaElapsedMs));
 assert.equal(attempted,1);
});
test('BEGIN failure is classified and connection released without false COMMIT',async()=>{
 const queries=[];let releases=0;
 const c={query:async(q)=>{queries.push(q);throw Error('forced fixture failure');},release:()=>{releases++;}};
 const s=createRoomLeaseStore({query:assert.fail,connect:async()=>c});
 await assert.rejects(s.commitFencedTurn(args),e=>e.qaStage==='begin'&&Number.isInteger(e.qaElapsedMs));
 assert.deepEqual(queries,['BEGIN']);assert.equal(releases,1);
});
