'use strict';
// Offline deterministic comparison; no sockets, database or cloud calls.
const assert = require('node:assert/strict');
const hour = 3600000, cadence = 5000, rooms = 250;
function pace(responseMs) {
  let closed = 0, planned = 0, sent = 0, inFlight = 0, verifiedBeforeCutoff = 0;
  for (let i = 0; i < rooms; i++) {
    const first = cadence + i * (cadence / rooms);
    for (let due = first; due < hour; due += cadence + responseMs) closed++;
    let outstandingUntil = -Infinity;
    for (let due = first; due < hour; due += cadence) {
      planned++;
      if (due < outstandingUntil) { inFlight++; continue; }
      sent++; outstandingUntil = due + responseMs;
      if (outstandingUntil < hour) verifiedBeforeCutoff++;
    }
  }
  assert.equal(planned, sent + inFlight);
  return { responseMs, closed, planned, sent, inFlight, verifiedBeforeCutoff };
}
const bounds = [25,50,75,100,125,150,175,200,250,300,400,500,750,1000,1500,2000,3000,5000,10000,20000,45000];
function histogram(shard, values, anchorMs=0) {
  const buckets = Array(bounds.length+1).fill(0);
  for (const v of values) {
    const i = bounds.findIndex(limit=>v<=limit);
    buckets[i<0?bounds.length:i]++;
  }
  return {shard,anchorMs,window:0,windowMs:300000,kind:'roll',
    bounds:[...bounds],n:values.length,buckets,maxMs:values.length?Math.max(...values):null};
}
function merge(rows) {
  if (!rows.length) throw Error('empty input');
  const {anchorMs,window,windowMs,kind} = rows[0];
  const buckets = Array(bounds.length+1).fill(0), ids = new Set();
  let n=0, maxMs=null;
  for (const r of rows) {
    if (!r.shard || ids.has(r.shard) || r.anchorMs!==anchorMs ||
        r.window!==window || r.windowMs!==windowMs || r.kind!==kind ||
        JSON.stringify(r.bounds)!==JSON.stringify(bounds) ||
        r.buckets.length!==buckets.length ||
        r.buckets.some(v=>!Number.isSafeInteger(v)||v<0) ||
        !Number.isSafeInteger(r.n)||r.n<0||r.buckets.reduce((a,b)=>a+b,0)!==r.n ||
        (r.n ? !Number.isFinite(r.maxMs)||r.maxMs<0 : r.maxMs!==null))
      throw Error('incompatible or corrupt shard');
    ids.add(r.shard); n+=r.n;
    r.buckets.forEach((count,i)=>{buckets[i]+=count;});
    if(r.n)maxMs=Math.max(maxMs??0,r.maxMs);
  }
  function percentile(p) {
    if (!n) return null;
    const target=Math.ceil(p*n);
    let count=0;
    const i=buckets.findIndex(v=>(count+=v)>=target);
    return bounds[i]??maxMs;
  }
  return {n,p95UpperMs:percentile(.95),p99UpperMs:percentile(.99),maxMs};
}
const values = (n,v)=>Array(n).fill(v);
const a=histogram('A',[...values(97,100),...values(2,200),950]);
const a2=histogram('A',[...values(95,100),...values(4,200),950]);
const b=histogram('B',[...values(93,100),...values(7,400)]);
assert.deepEqual(merge([a]),merge([a2]));
assert.equal(merge([a,b]).p95UpperMs,100);
assert.equal(merge([a2,b]).p95UpperMs,200);
assert.throws(()=>merge([a,a]),/incompatible/);
assert.throws(()=>merge([a,{...b,anchorMs:1}]),/incompatible/);
assert.throws(()=>merge([a,{...b,n:3}]),/incompatible/);
const rates=[250,2000,7500].map(pace);
assert.equal(rates[0].planned,rates[1].planned);
assert.equal(rates[0].closed,171200);
assert.equal(rates[1].closed,128450);
assert.equal(rates[2].inFlight,89750);
console.log(JSON.stringify({rates,pooled:[merge([a,b]),merge([a2,b])]},null,2));
