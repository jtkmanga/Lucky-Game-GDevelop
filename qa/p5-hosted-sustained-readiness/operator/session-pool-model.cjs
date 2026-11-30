'use strict';
// Deterministic planning model. No provider, DB, socket, or production access.
const assert = require('node:assert/strict');

function sessions(listeners, slots, health, replacement, startup) {
  const steady = listeners * slots + health;
  return { steady, overlap: steady + replacement * slots,
    overlapWithPreflight: steady + replacement * slots + startup };
}

function fifoCheckout(arrivals, concurrency, holdMs) {
  const slots = Array(concurrency).fill(0);
  const waits = arrivals.map((at) => {
    const slot = slots.indexOf(Math.min(...slots));
    const start = Math.max(at, slots[slot]);
    slots[slot] = start + holdMs;
    return start - at;
  }).sort((a, b) => a - b);
  return { p95Ms: waits[Math.ceil(.95 * waits.length) - 1], maxMs: waits.at(-1) };
}

const topologies = [sessions(20, 3, 1, 1, 0), sessions(4, 2, 1, 1, 1),
  sessions(5, 2, 1, 1, 1), sessions(4, 3, 1, 1, 1)];
assert.deepEqual(topologies.map(x => Object.values(x)), [[61, 64, 64], [9, 11, 12],
  [11, 13, 14], [13, 16, 17]]);
const flat = Array.from({length: 120}, (_, i) => i * 25);
const burst = flat.map(at => Math.floor(at / 250) * 250);
const checkouts = [10, 40, 100].map(holdMs => ({
  holdMs, flat2: fifoCheckout(flat, 2, holdMs), burst2: fifoCheckout(burst, 2, holdMs),
  burst3: fifoCheckout(burst, 3, holdMs),
}));
assert.deepEqual(checkouts.map(x => x.burst2.maxMs), [40, 160, 3150]);
assert.deepEqual(checkouts.map(x => x.flat2.maxMs), [0, 0, 2950]);
console.log(JSON.stringify({topologies, checkouts}, null, 2));
