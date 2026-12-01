'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {makeResumeLookup}=require('./resume-lookup.cjs');
test('coalesces verified UIDs, routes SQL answers by UID, preserves a confirmed empty result',async()=>{
 const ids=[randomUUID(),randomUUID()],calls=[];
 const q=makeResumeLookup({query:async(_sql,args)=>{calls.push(args);return {rows:[{uid:ids[1],room_id:null},{uid:ids[0],room_id:'room'}]};}});
 const a=q.find(ids[0]);assert.equal(a,q.find(ids[0]));
 assert.deepEqual(await Promise.all([a,q.find(ids[1])]),['room',null]);
 assert.deepEqual(calls,[[ids]]);
});
test('a failed or incomplete batch is never treated as an absent room',async()=>{
 const a=parse=>makeResumeLookup({query:parse});
 await assert.rejects(a(async()=>({rows:[]})).find(randomUUID()),/incomplete/);
 await assert.rejects(a(async()=>{throw Error('PG interrupted')}).find(randomUUID()),/interrupted/);
});
