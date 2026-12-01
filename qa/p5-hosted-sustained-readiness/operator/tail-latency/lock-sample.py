"""Add read-only aggregated wait samples without retaining SQL text or IDs."""
from pathlib import Path
import sys
p=Path(sys.argv[1]);s=p.read_text()
a=" (SELECT count(*)::int FROM pg_stat_activity WHERE usename=$1 AND backend_type='client backend') writers,"
assert s.count(a)==1
s=s.replace(a,a+"""
 (SELECT count(*)::int FROM pg_stat_activity WHERE usename=$1 AND wait_event_type='Lock') lock_wait,
 (SELECT count(*)::int FROM pg_stat_activity WHERE usename=$1 AND wait_event_type='IO') io_wait,
 (SELECT count(*)::int FROM pg_stat_activity WHERE usename=$1 AND state='active' AND wait_event_type IS NULL) active_no_wait,""")
a="const result={stageErrors,trace:"
assert s.count(a)==1
s=s.replace(a,"""const waitSamples={sampleCount:samples.length,lockObserved:samples.filter(x=>x.lock_wait>0).length,
  peakLock:Math.max(0,...samples.map(x=>x.lock_wait)),peakIo:Math.max(0,...samples.map(x=>x.io_wait)),
  peakActive:Math.max(0,...samples.map(x=>x.active_no_wait))};
 const result={waitSamples,stageErrors,trace:""")
p.write_text(s)
