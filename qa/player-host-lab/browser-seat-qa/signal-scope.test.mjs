import assert from 'node:assert/strict';
import {test} from 'node:test';
import {routeDescription} from './signal-scope.mjs';
const current={host:1,epoch:2,seats:[0,1,2,3]};
const offer={to:0,epoch:2,type:'offer',sdp:'v=0\r\n'}, answer={...offer,type:'answer',to:1};
test('routes descriptions between the current host and one peer',()=>{
 assert.equal(routeDescription(offer,1,current).to,0);
 assert.equal(routeDescription(answer,0,current).to,1);
});
test('old epoch cannot forward after migration',()=>assert.throws(()=>routeDescription({...offer,epoch:1},1,current),/SIGNAL_EPOCH/));
test('room peers cannot send descriptions outside host direction and scope',()=>{
 assert.throws(()=>routeDescription(offer,2,current),/SIGNAL_DIRECTION/);
 assert.throws(()=>routeDescription({...answer,to:3},0,current),/SIGNAL_DIRECTION/);
 assert.throws(()=>routeDescription({...offer,to:4},1,current),/SIGNAL_SEAT/);
});
test('rejects unexpected fields and oversized descriptions',()=>{
 assert.throws(()=>routeDescription({...offer,room:'other'},1,current),/SIGNAL_FIELDS/);
 assert.throws(()=>routeDescription({...offer,sdp:'v=0'+ 'a'.repeat(24000)},1,current),/SIGNAL_SIZE/);
});

test('pair version changes on either reconnect but is independent of other peers and direction',async()=>{
 const {pairGeneration}=await import('./signal-scope.mjs');
 const first=[1,1,1,1], second=[1,1,1,2];
 assert.equal(pairGeneration(first,0,3),'1:1');
 assert.equal(pairGeneration(second,3,0),'1:2');
 assert.equal(pairGeneration(second,0,2),'1:1');
 assert.equal(pairGeneration([2,0,1,2],0,3),'2:2');
 assert.equal(pairGeneration([2,0,1,2],0,1),null);
});
