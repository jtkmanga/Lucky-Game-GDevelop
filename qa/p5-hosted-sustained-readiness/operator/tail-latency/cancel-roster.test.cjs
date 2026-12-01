'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {setTimeout:sleep}=require('node:timers/promises');
const {makePriorityPool}=require('./cancel-profile/runtime/backend/supabase/priority-pool.cjs');
const {makeResumeLookup}=require('./cancel-profile/runtime/backend/supabase/resume-lookup.cjs');
test('obsolete read is removed before SQL but a queued write still runs',async()=>{
 let queries=[];const raw={connect:async()=>({query:async(q)=>{queries.push(q);return {rows:[]}},release(){}}),end:async()=>{}};
 const p=makePriorityPool(raw),a=await p.turn.connect(),b=await p.turn.connect(),ctl=new AbortController();
 const read=assert.rejects(p.general.queryRead(ctl.signal,'SELECT 1'),{code:'POOL_READ_ABORTED'});
 const write=p.turn.query('UPDATE fixture');
 ctl.abort();await read;a.release();await write;b.release();await p.close();
 assert.deepEqual(queries,['UPDATE fixture']);assert.equal(p.stats().staleReadDropped,1);
});
test('one live member of a lookup batch prevents abandoning the read',async()=>{
 let resolveBatch,sig,abortBeforeResult=false;const a=randomUUID(),b=randomUUID(),room=randomUUID();
 const lookup=makeResumeLookup({queryRead:(signal)=>{sig=signal;return new Promise(r=>{resolveBatch=r;});}});
 // Two overlapping calls share the same read, and a completed lookup still returns by verified UID.
 const one=lookup.find(a),two=lookup.find(b);await sleep(20);
 assert.equal(sig.aborted,false);abortBeforeResult=sig.aborted;
 resolveBatch({rows:[{uid:b,room_id:null},{uid:a,room_id:room}]});
 assert.deepEqual(await Promise.all([one,two]),[room,null]);assert.equal(abortBeforeResult,false);
});
test('an earlier deadline does not cancel a shared batched read for a later member',async()=>{
 const ids=Array.from({length:3},()=>randomUUID()),room=randomUUID(),batches=[];
 const lookup=makeResumeLookup({queryRead:(signal,_sql,args)=>new Promise(resolve=>batches.push({signal,ids:args[0],resolve}))});
 const blocker=lookup.find(ids[0]);await sleep(30);
 const rejected=assert.rejects(lookup.find(ids[1]),{code:'ROSTER_DEADLINE'});
 await sleep(100);const live=lookup.find(ids[2]);
 batches[0].resolve({rows:[{uid:ids[0],room_id:null}]});assert.equal(await blocker,null);
 await rejected;assert.deepEqual(batches[1].ids,[ids[1],ids[2]]);assert.equal(batches[1].signal.aborted,false);
 batches[1].resolve({rows:[{uid:ids[1],room_id:null},{uid:ids[2],room_id:room}]});assert.equal(await live,room);
});
