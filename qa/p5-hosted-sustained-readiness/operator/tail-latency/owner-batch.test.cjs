'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {setTimeout:sleep}=require('node:timers/promises');
const {drainOwnerBatch}=require('./owner-batch.cjs');
test('never overlaps the same room, limits total concurrency to two',async()=>{
 const live=new Set(),done=[];let peak=0;
 const input=['a','b','a','c','c','d'].map((room_id,n)=>({room_id,n}));
 await drainOwnerBatch(input,async c=>{
  assert.equal(live.has(c.room_id),false);
  live.add(c.room_id);peak=Math.max(peak,live.size);
  await sleep(5);done.push(c.n);live.delete(c.room_id);
 });
 assert.equal(peak,2);assert.ok(done.indexOf(0)<done.indexOf(2));assert.ok(done.indexOf(3)<done.indexOf(4));
 assert.deepEqual(done.toSorted((a,b)=>a-b),[0,1,2,3,4,5]);
});
test('drains existing in-flight work, does not retry or start new rooms after failure',async()=>{
 const calls=[];
 await assert.rejects(drainOwnerBatch(['a','b','c','d'].map(room_id=>({room_id})),async c=>{
  calls.push(c.room_id);
  if(c.room_id==='a'){await sleep(2);throw Error('commit uncertain');}await sleep(8);calls.push('b done');
 }),/commit uncertain/);
 assert.deepEqual(calls,['a','b','b done']);
});
