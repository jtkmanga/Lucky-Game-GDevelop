'use strict';
const {getPeriod,previousPeriod}=require('../../backend/storage/score-periods.cjs');
const modes=['free','vip'];
const MAX=64;
function validMs(x){
 return Number.isSafeInteger(x)&&x>=0&&Number.isFinite(new Date(x).valueOf());
}
// Pure preflight. Plans only from a verified deployment epoch, never returns a
// patch or accepts client clocks. The adapter must attest complete privileged
// reads for exactly these intervals before calling it.
function planArchiveCoverage({verifiedFrom,nowMs,archives,completeRead}){
 if(!validMs(nowMs)||completeRead!==true||!Array.isArray(archives)||
    Object.keys(verifiedFrom??{}).length!==2||modes.some(m=>!validMs(verifiedFrom?.[m])))
  throw Error('ARCHIVE_COVERAGE_UNVERIFIED');
 const expected=new Map(),prev={};
 for(const mode of modes){
  const first=verifiedFrom[mode],open=getPeriod(mode,nowMs).startMs;
  if(first>open||getPeriod(mode,first).startMs!==first)throw Error('ARCHIVE_COVERAGE_EPOCH');
  const immediate=previousPeriod(mode,nowMs);
  prev[mode]=immediate.startMs;
  for(let start=first;start<open;){
   if(expected.size>=MAX)throw Error('ARCHIVE_COVERAGE_LIMIT');
   const period=getPeriod(mode,start);
   expected.set(mode+':'+start,period);
   start=period.endMs;
  }
 }
 const seen=new Set();
 for(const row of archives){
  if(!modes.includes(row?.mode)||!validMs(row.startMs)||!validMs(row.endMs))
   throw Error('ARCHIVE_COVERAGE_ROW');
  const key=row.mode+':'+row.startMs, period=expected.get(key);
  if(!period||period.endMs!==row.endMs||seen.has(key))throw Error('ARCHIVE_COVERAGE_ROW');
  seen.add(key);
 }
 const missing=[...expected].filter(([key])=>!seen.has(key)).map(([,p])=>p);
 return Object.freeze({verifiedCount:seen.size,
   immediatePrevious:missing.filter(p=>p.startMs===prev[p.mode]),
   requiresCatchUp:missing.filter(p=>p.startMs!==prev[p.mode])});
}
module.exports={planArchiveCoverage};
