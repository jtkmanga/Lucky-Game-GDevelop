import test from 'node:test';
import assert from 'node:assert/strict';
import {routeOption} from './relay-choice.mjs';
const base={directReady:false,privateOnly:false,relayAllocated:false,relayRemainingBytes:4000,wssRemainingBytes:4000,estimatedRelayBytes:2000,estimatedWssBytes:1000};
test('direct before relay, but never expose peer path if privacy is required',()=>{
 assert.equal(routeOption({...base,directReady:true}),'direct-rtc');
 assert.equal(routeOption({...base,directReady:true,privateOnly:true}),'private-authoritative-wss');
});
test('prefer bounded WSS over new relay; unknown quotas cannot trigger new allocations',()=>{
 assert.equal(routeOption(base),'private-authoritative-wss');
 assert.equal(routeOption({...base,relayAllocated:true}),'continue-turn');
 assert.equal(routeOption({...base,relayAllocated:true,relayRemainingBytes:0}),'private-authoritative-wss');
 assert.equal(routeOption({...base,wssRemainingBytes:undefined}),'allocate-turn-within-budget');
 assert.equal(routeOption({...base,wssRemainingBytes:undefined,relayRemainingBytes:null}),'hold-new-seats');
});
