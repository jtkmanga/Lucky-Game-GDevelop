'use strict';
// Offline model: pass the observer-slot-budget.cjs path from pinned bundle.
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
if (!process.argv[2]) throw Error('Pass pinned observer-slot-budget.cjs');
const { createObserverSlotBudget } = require(resolve(process.argv[2]));
const roomCount = 250;
function expectedRemote(n) {
  let total = 0;
  for (let sample = 0; sample < n ** 4; sample++) {
    let code = sample;
    const seats = Array(n).fill(0);
    for (let j = 0; j < 4; j++) { seats[code % n]++; code = Math.floor(code / n); }
    total += 4 - Math.max(...seats);
  }
  return roomCount * total / n ** 4;
}
function replay({ size = 4, remotePerRoom, waiting, skew }) {
  const listeners = Array.from({length: size}, () => ({
    slots: createObserverSlotBudget(64), remote: 0, local: 0, accepted: 0,
    blocked: 0, blockedWaiters: 0, blockedReplacements: 0,
  }));
  for (let room = 0; room < roomCount; room++) {
    listeners[room % size].local += 4 - remotePerRoom;
    for (let seat = 1; seat <= remotePerRoom; seat++) {
      const l = listeners[(room + 1) % size];
      l.remote++;
      if (l.slots.acquire('r' + room + ':' + seat)) l.accepted++;
      else l.blocked++;
    }
  }
  for (const l of listeners) {
    for (let i = 0; i < waiting; i++) if (!l.slots.acquire('w' + i)) l.blockedWaiters++;
  }
  for (let i = 0; i < skew; i++) if (!listeners[0].slots.acquire('relocated' + i)) listeners[0].blockedReplacements++;
  return listeners.map(({slots, ...l}) => l);
}
const baseline = replay({remotePerRoom:0,waiting:8,skew:12});
const split = replay({remotePerRoom:2,waiting:0,skew:0});
const nearFull = replay({remotePerRoom:1,waiting:0,skew:0});
const skewed = replay({remotePerRoom:1,waiting:1,skew:12});
assert(baseline.every(l=>l.blockedWaiters===0 && l.blockedReplacements===0));
assert.equal(split.reduce((a,l)=>a+l.blocked,0),244);
assert.deepEqual(nearFull.map(l=>64-l.accepted),[2,1,1,2]);
assert.equal(skewed[0].blockedReplacements,11);
const b=createObserverSlotBudget(1), old=b.acquire('same'), replace=b.acquire('same');
assert(old && replace && b.acquire('other')===null);
old(); old(); assert.equal(b.acquire('other'),null); replace(); assert(b.acquire('other'));
assert.equal(expectedRemote(4),468.75);
assert.equal(expectedRemote(5),512);
console.log(JSON.stringify({baseline,split,nearFull,skewed,randomExpectedRemote:[expectedRemote(4),expectedRemote(5)]},null,2));
