from pathlib import Path
import json,sys
def ingest(n):
 p=Path(n+'.log')
 lines=p.read_text().splitlines()
 out={'ramp':[]}
 for line in lines:
  if not line.startswith('{'):continue
  a=json.loads(line); op=a.pop('event')
  if op=='checkout':continue
  if op=='ramp':out[op].append(a);continue
  if op=='steady':
   a['sampleCount']=len(a.pop('samples'));a.pop('listenerPoolAfter',None)
   a['counts']={k:sum(q[k] for q in a['epochs']) for k in a['epochs'][0]}
  out[op]=a
 if 'cleanup' not in out:
  out['firstDiagnostic']=next((l for l in lines if l.startswith(('Error','AssertionError'))),None)
 return out
runs={n:ingest(n) for n in sys.argv[1:]}
d={'hosted':False,'newProviderCostUsd':0,'postgres':'17.12','runs':runs}
if Path('scale10-selection.txt').exists():d['capacitySelection']=Path('scale10-selection.txt').read_text().strip()
Path('results.json').write_text(json.dumps(d,separators=(',',':'))+'\n')
for k,a in runs.items():
 if 'steady' not in a: print(k,a.get('failure'));continue
 x=a['steady']
 print(k,'cleanup',bool(a.get('cleanup')),'trace',x['trace'],'counts',x['counts'],'receipts',x['durable'],'awards',x['awards'])
