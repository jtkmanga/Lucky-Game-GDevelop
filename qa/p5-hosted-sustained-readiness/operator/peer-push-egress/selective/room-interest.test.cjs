'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createRoomInterest}=require('./room-interest.cjs');
const flip=(roomId,on=true)=>({op:'roomInterest',roomId,on});
test('a room reaches only workers subscribed to that room; never the sender',()=>{
 const book=createRoomInterest(),r=randomUUID(),other=randomUUID();
 for(const shard of ['a','b','c'])assert.equal(book.addListener(shard),true);
 assert.equal(book.flip('b',flip(r)),true);
 assert.equal(book.flip('a',flip(r)),true);
 assert.equal(book.flip('c',flip(other)),true);
 assert.deepEqual(book.recipients(r,'a'),['b']);
 assert.deepEqual(book.recipients(other,'a'),['c']);
});
test('idempotent update, last observer removal and worker exit clear routing state',()=>{
 const book=createRoomInterest(),rooms=[randomUUID(),randomUUID(),randomUUID()];
 book.addListener('a');book.addListener('b');
 for(const r of rooms)assert.equal(book.flip('a',flip(r)),true);
 assert.equal(book.flip('a',flip(rooms[0])),true);
 assert.equal(book.flip('b',flip(rooms[0])),true);
 book.flip('b',flip(rooms[0],false));
 assert.deepEqual(book.recipients(rooms[0],null),['a']);
 book.removeListener('a');
 assert.deepEqual(book.size(),{workers:1,rooms:0});
 assert.deepEqual(book.recipients(rooms[0],null),[]);
});
test('bounded subscriptions and malformed or unknown child updates fail closed',()=>{
 const book=createRoomInterest({maxRoomsPerListener:1,maxListeners:1}),r=randomUUID(),other=randomUUID();
 assert.equal(book.addListener('a'),true);assert.equal(book.addListener('b'),false);
 assert.equal(book.flip('b',flip(r)),false);
 assert.equal(book.flip('a',flip('not-a-room')),false);
 assert.equal(book.flip('a',flip(r,'true')),false);
 assert.equal(book.flip('a',flip(r)),true);
 assert.equal(book.flip('a',flip(other)),false);
 assert.equal(book.flip('a',flip(r,false)),true);
 assert.equal(book.flip('a',flip(other)),true);
 assert.deepEqual(book.size(),{workers:1,rooms:1});
});
