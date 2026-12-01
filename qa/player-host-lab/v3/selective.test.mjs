import {test} from 'node:test';
import assert from 'node:assert/strict';
import {recipients,fallbackSeats} from './selective.mjs';
test('delivery to the actor is never duplicated, disconnected seats excluded',()=>{
 assert.deepEqual(recipients(0,[0,1,1,3],[0,1,2]),[0,1]);
 assert.throws(()=>recipients(3,[0],[0,1,2]),/ACTOR_NOT_LIVE/);
 assert.throws(()=>recipients(0,[4],[0,1,2]),/BAD_SEAT/);
});
test('at most three extra seats and only sockets in the fixture room',()=>{
 for(let a=0;a<4;a++)for(let n=0;n<4;n++){
  const live=[0,1,2,3],out=recipients(a,fallbackSeats(a,n),live);
  assert.equal(out[0],a);assert.equal(out.length,1+n);
 }
});
