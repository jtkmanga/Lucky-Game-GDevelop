'use strict';
const fs = require('node:fs');
const SHA = 'ea3522f1e927805ebed75f8120817dbcd64b402f';
const SINGAPORE_SHA = 'ac871876e45b3885de3ee8f6719e414c5073c5b8';
const STATE_LIMIT_MS = 10000;
const MAX_OBSERVATION_GAP_MS = 1000;
const valid = n => Number.isSafeInteger(n) && n >= 0;
const keys = (obj, expected) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === expected.length && expected.every(k => Object.hasOwn(obj, k));

// One room, one monotonic driver clock. Report ranges, not network latency.
// Only sanitized booleans, timing bounds, counts and aliases may enter evidence.
function evaluate(input, profile = 'virginia-balanced') {
  const singapore = profile === 'singapore-free4';
  if (!singapore && profile !== 'virginia-balanced') return {verdict:'INVALID_EVIDENCE'};
  const invalid = () => ({verdict: 'INVALID_EVIDENCE'});
  if (!keys(input, ['sha','clients','deliveries','logWindowComplete','lockTimeouts','authFailures',
    'roomStateAgrees','receiptCheck','cleanupVerified','withinApprovedWindow']) || input.sha !== (singapore ? SINGAPORE_SHA : SHA) ||
    !Array.isArray(input.clients) || input.clients.length !== 4 || !Array.isArray(input.deliveries) ||
    input.deliveries.length > 8 || !valid(input.lockTimeouts) || !valid(input.authFailures) ||
    ['logWindowComplete','roomStateAgrees','receiptCheck','cleanupVerified','withinApprovedWindow']
      .some(k => typeof input[k] !== 'boolean')) return invalid();
  const range = (x, absentOK = false) => Array.isArray(x) && x.length === 2 && valid(x[0]) &&
    ((absentOK && x[1] === null) || (valid(x[1]) && x[0] <= x[1]));
  for (const x of input.clients) {
    if (!keys(x, ['seat','join','preparing','state']) || !valid(x.seat) || x.seat > 3 ||
        !range(x.join) || (x.preparing !== null && !range(x.preparing)) || !range(x.state, true) ||
        x.state[0] < x.join[0] ||
        (x.preparing && (x.preparing[0] < x.join[0] ||
          (x.state[1] !== null && x.preparing[0] > x.state[1])))) return invalid();
  }
  if (new Set(input.clients.map(x => x.seat)).size !== 4) return invalid();
  const seats = new Map();
  for (const d of input.deliveries) {
    if (!keys(d, ['seat','listener','revision','event']) || !valid(d.seat) || d.seat > 3 ||
        !['A','B'].includes(d.listener) || d.revision !== 0 || d.event !== 'start' || seats.has(d.seat)) return invalid();
    seats.set(d.seat, d.listener);
  }
  const count = [...seats.values()].filter(v => v === 'A').length;
  const fourth = [Math.max(...input.clients.map(c => c.join[0])), Math.max(...input.clients.map(c => c.join[1]))];
  const allObserved = input.clients.every(c => c.state[1] !== null);
  const latestStateLower = Math.max(...input.clients.map(c => c.state[0]));
  const lower = Math.max(0, latestStateLower - fourth[1]);
  const upper = allObserved ? Math.max(...input.clients.map(c => c.state[1])) - fourth[0] : null;
  if (upper !== null && upper < 0) return invalid();
  const timing = {
    fourthToAllMs: [lower, upper],
    bySeat: input.clients.toSorted((a,b) => a.seat-b.seat).map(c => ({
      seat: c.seat,
      joinToPreparingMs: c.preparing ? [Math.max(0,c.preparing[0]-c.join[1]),c.preparing[1]-c.join[0]] : null,
      preparingToStateMs: c.preparing && c.state[1] !== null ?
        [Math.max(0,c.state[0]-c.preparing[1]),c.state[1]-c.preparing[0]] : null
    }))
  };
  const weakTiming = input.clients.some(c => c.join[1]-c.join[0]>MAX_OBSERVATION_GAP_MS ||
    (c.state[1] !== null && c.state[1]-c.state[0]>MAX_OBSERVATION_GAP_MS));
  const flags = [];
  if (!input.cleanupVerified) flags.push('CLEANUP_NOT_VERIFIED');
  if (!input.withinApprovedWindow) flags.push('WINDOW_BREACH');
  if (input.authFailures) flags.push('DB_AUTH_FAILURE');
  if (input.lockTimeouts) flags.push('LOCK_TIMEOUT');
  if (lower > STATE_LIMIT_MS) flags.push('MATCH_TOO_SLOW');
  if (!input.roomStateAgrees) flags.push('STATE_NOT_VERIFIED');
  if (!input.receiptCheck) flags.push('RECEIPTS_NOT_VERIFIED');
  const spread = seats.size !== 4 ? 'unknown' : count === 2 ? '2+2'
    : count === 1 || count === 3 ? '1+3' : '4+0';
  const timingVerdict = lower > STATE_LIMIT_MS ? 'NO_GO'
    : !allObserved || weakTiming || upper === null || upper > STATE_LIMIT_MS ? 'INCONCLUSIVE' : 'PASS';
  const crossReplicaProof = spread === '2+2' || (singapore && spread === '1+3');
  const incomplete = !input.logWindowComplete || timingVerdict !== 'PASS' || !crossReplicaProof;
  return {verdict:flags.length ? 'NO_GO' : incomplete ? 'INCONCLUSIVE' : 'PASS_ONE_ROOM',
    flags, timing, distribution:[count,seats.size-count], observedClients:input.clients.filter(c => c.state[1]!==null).length,
    matchmakingBudgetMs:STATE_LIMIT_MS,
    ...(singapore ? {profile, topology:spread, timingVerdict} : {})};
}
module.exports = {evaluate, SHA, SINGAPORE_SHA};
if (require.main === module) {
  try {
    const raw = fs.readFileSync(0,'utf8');
    const v = raw.length <= 16_384 ? evaluate(JSON.parse(raw),process.argv[2]) : {verdict:'INVALID_EVIDENCE'};
    console.log(JSON.stringify(v));
    process.exitCode = v.verdict === 'PASS_ONE_ROOM' ? 0 : 1;
  } catch { console.log('{"verdict":"INVALID_EVIDENCE"}'); process.exitCode = 1; }
}
