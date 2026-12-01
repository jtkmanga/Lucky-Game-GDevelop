'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {setTimeout:sleep}=require('node:timers/promises');
const {makeResumeLookup}=require('./outer-hold-profile/runtime/backend/supabase/resume-lookup.cjs');
test('outer deadline distinguishes in-flight lookup from one waiting for a batch',async()=>{
 let release;const seen=[];
 const lookup=makeResumeLookup({query:()=>new Promise(r=>{release=r;})},(_start,state,batch)=>seen.push([state,batch]));
 const a=assert.rejects(lookup.find(randomUUID()),{code:'ROSTER_DEADLINE'});
 await sleep(25);
 const b=assert.rejects(lookup.find(randomUUID()),{code:'ROSTER_DEADLINE'});
 await Promise.all([a,b]);
 assert.deepEqual(seen,[['awaiting_batch_query',1],['awaiting_batch_dispatch',0]]);
 release({rows:[]});
});
