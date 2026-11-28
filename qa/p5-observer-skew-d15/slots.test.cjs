'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createObserverSlotBudget}=require('../../backend/railway/observer-slot-budget.cjs');
test('queue promotion and observer attachment share the same UID slot',()=>{
 const b=createObserverSlotBudget(1),queued=b.acquire('verified-a'),active=b.acquire('verified-a');
 assert.ok(queued&&active);
 assert.equal(b.acquire('verified-b'),null);
 queued();queued();
 assert.equal(b.acquire('verified-b'),null);
 active();active();
 const second=b.acquire('verified-b');assert.ok(second);second();
 assert.ok(b.acquire('verified-a'));
});
test('pending distinct connections cannot oversubscribe capacity',()=>{
 const b=createObserverSlotBudget(2);
 const attaching=b.acquire('verified-x');
 const placing=b.acquire('verified-y');
 assert.ok(attaching&&placing);
 assert.equal(b.acquire('verified-z'),null);
 attaching();assert.ok(b.acquire('verified-z'));placing();
});
