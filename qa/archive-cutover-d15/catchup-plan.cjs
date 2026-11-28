'use strict';
const {getPeriod}=require('../../backend/storage/score-periods.cjs');
const {planArchiveCoverage}=require('./coverage-plan.cjs');
const CLOSED_CAP=7;
// Report one reviewed target only. If coverage has aged out in this mode,
// return an explicit hold rather than silently jumping ahead.
function selectNextCatchup({mode,verifiedFrom,nowMs,archives,completeRead}){
 if(!['free','vip'].includes(mode))throw Error('ARCHIVE_CATCHUP_MODE');
 const plan=planArchiveCoverage({verifiedFrom,nowMs,archives,completeRead});
 const current=getPeriod(mode,nowMs);
 const lower=current.startMs-CLOSED_CAP*(current.endMs-current.startMs);
 const missing=[...plan.requiresCatchUp,...plan.immediatePrevious]
   .filter(p=>p.mode===mode).sort((a,b)=>a.startMs-b.startMs);
 const agedOut=missing.filter(p=>p.startMs<lower);
 if(agedOut.length)return {status:'hold_aged_out',target:null,missingOlder:agedOut};
 if(!missing.length)return {status:'nothing_to_close',target:null,missingOlder:[]};
 return {status:'review_one',target:missing[0],missingOlder:[]};
}
module.exports={selectNextCatchup};
