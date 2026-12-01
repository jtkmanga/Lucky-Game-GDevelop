"""On first deadline, sample existing loopback operator connection. No SQL text."""
from pathlib import Path
import sys
p=Path(sys.argv[1]);s=p.read_text()
a="const diagnostics={},offerReadbacks=[],probeTimeouts=[],stageErrors=[],wsActionErrors=[],holdSamples=[];"
assert s.count(a)==1
s=s.replace(a,a+"""
const pgHolds=[],pgHoldTasks=[],pgSampledSides=new Set();
function samplePgHold(op,side){
 if(pgSampledSides.has(side)||pgSampledSides.size>=5)return;
 pgSampledSides.add(side);
 const started=performance.now();
 pgHoldTasks.push(op.query({text:`SELECT state,wait_event_type,wait_event,
 integer '1' * floor(extract(epoch FROM clock_timestamp()-query_start)*1000)::int AS query_age_ms,
 integer '1' * floor(extract(epoch FROM clock_timestamp()-xact_start)*1000)::int AS tx_age_ms
 FROM pg_stat_activity WHERE usename=$1 AND application_name=$2
 ORDER BY backend_start LIMIT 2`,values:[role,'lucky-sg100-local-'+side],query_timeout:450})
 .then(x=>pgHolds.push({side,lagMs:Math.round(performance.now()-started),rows:x.rows}),()=>{}));
}""")
a="holdSamples.push({side,...JSON.parse(line.slice(15))});"
assert s.count(a)==1
s=s.replace(a,a+"samplePgHold(op,side);")
a="runTest().catch(e=>{console.log(JSON.stringify({event:'failure',holdSamples,"
assert s.count(a)==1
s=s.replace(a,"runTest().catch(async e=>{await Promise.allSettled(pgHoldTasks);console.log(JSON.stringify({event:'failure',pgHolds,holdSamples,")
a="const result={holdSamples,priority,"
assert s.count(a)==1
s=s.replace(a,"await Promise.allSettled(pgHoldTasks);\n const result={pgHolds,holdSamples,priority,")
p.write_text(s)
