import assert from 'node:assert/strict';
import {test} from 'node:test';
import {turnRoute} from './delivery-route.mjs';
test('one mixed room: immediate WSS for unconfirmed peer; current ready peer gets direct grace',()=>{
 const ready=new Map([[1,2],[2,1]]);
 assert.deepEqual([0,1,2,3].map(seat=>turnRoute(seat,0,2,ready,true)),
  ['host-control','notice-only','wss-push','wss-push']);
});
test('loss of host immediately pushes signed receipts to all online seats regardless of earlier ICE',()=>{
 assert.deepEqual([0,1,2,3].map(seat=>turnRoute(seat,0,2,new Map([[1,2]]),false)),Array(4).fill('wss-push'));
});
