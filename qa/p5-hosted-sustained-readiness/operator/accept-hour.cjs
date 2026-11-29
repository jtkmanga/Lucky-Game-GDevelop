'use strict';
// Reduces read-only evidence. A terminal log or successful deploy alone is
// never a sustained PASS. No network, credentials, change or auto-deploy.
const HOUR=3600000,WINDOWS=12,ROLES=['a','b','runner'];
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const nat=(n,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
const finite=n=>Number.isFinite(n)&&n>=0;
function evaluate({run,runner,db,serviceMetrics,cleanup,usageUsd,approvedUsd}={}){
 const missing=[];
 const check=(ok,key)=>{if(!ok)missing.push(key);};
 check(uuid.test(run??'')&&runner?.run===run&&db?.run===run,'run_identity');
 check(runner?.durationMs===HOUR&&runner?.attempts===100&&runner?.initialRooms===25,'full_hour_100_25');
 const coverage=runner?.coverage, latency=runner?.latency;
 check(Array.isArray(coverage)&&coverage.length===WINDOWS&&coverage.every((w,i)=>
  w?.index===i&&nat(w.samples,200)&&w.samples>=120&&nat(w.completed,18000)&&w.completed>0&&
  w.scheduled===w.completed&&w.failed===0&&w.inFlight===0&&w.minUnplannedOpenSockets===100&&
  nat(w.minActiveRooms,25)&&w.minActiveRooms>0),'coverage_all_twelve_windows');
 const count=Array.isArray(coverage)?coverage.reduce((n,w)=>n+(nat(w?.completed,18000)?w.completed:0),0):null;
 const rows=latency?.windows;
 const rollRows=Array.isArray(rows)?rows.map(w=>w?.roll):null;
 check(latency?.minutesPerWindow===5&&Array.isArray(rows)&&rows.length===WINDOWS&&rows.every((w,i)=>
  w?.index===i&&nat(w.roll?.n,18000)&&w.roll.n>0&&finite(w.roll.p95UpperMs)&&finite(w.roll.p99UpperMs)&&
  w.roll.p95UpperMs<=w.roll.p99UpperMs&&finite(w.roll.maxMs))&&
  rollRows.reduce((n,w)=>n+w.n,0)===latency.totals?.roll&&nat(count??-1,18000)&&latency.totals.roll<=count,'latency_twelve_windows');
 check(nat(runner?.finishes,500)&&runner.finishes>0&&nat(runner?.rematches,500)&&runner.rematches>0&&runner.rematches<=runner.finishes&&
  runner.finishes-runner.rematches<=25&&runner.reconnects===25&&runner.skips===25,'natural_turnover_and_faults');
 check(nat(db?.receipts,18000)&&db.receipts===db.revisionSum&&db.receipts===db.receiptBudgetUsed&&
  nat(count??-1,18000)&&db.rolls===count&&nat(db.timeouts,18000)&&db.timeouts>=25&&db.receipts===db.rolls+db.timeouts&&
  db.roster===100&&db.roomsTotal===25+runner?.rematches&&db.roomsFinished===runner?.finishes&&
  db.wins===db.roomsFinished&&db.winPoints===db.wins*10,'independent_db_reconciliation');
 check(ROLES.every(k=>['CPU_USAGE','MEMORY_USAGE_GB','NETWORK_TX_GB'].every(name=>{
  const m=serviceMetrics?.[k]?.find?.(x=>x.measurement===name);
  return nat(m?.sampleCount)&&m.sampleCount>0&&finite(m.max);
 })),'provider_cpu_ram_egress');
 check(finite(usageUsd)&&finite(approvedUsd)&&approvedUsd>0&&usageUsd<=approvedUsd,'cost_within_approval');
 check(cleanup?.removed===3&&cleanup?.verifiedReads>=2&&cleanup?.tokenRevoked===true&&
  cleanup?.qaEnvironmentRemoved===true&&cleanup?.schemas===0&&cleanup?.roles===0&&cleanup?.sessions===0&&
  nat(cleanup?.elapsedMs,4200000),'complete_cleanup_in_70m');
 return {status:missing.length?'NOT_ACCEPTED':'ACCEPTED',missing,completedRolls:count,
  timeoutsBeyondPlanned:nat(db?.timeouts,18000)&&db.timeouts>=25?db.timeouts-25:null};
}
module.exports={evaluate};
if(require.main===module){
 const data=JSON.parse(require('node:fs').readFileSync(process.argv[2],'utf8'));
 const result=evaluate(data);console.log(JSON.stringify(result,null,2));
 if(result.status!=='ACCEPTED')process.exitCode=1;
}
