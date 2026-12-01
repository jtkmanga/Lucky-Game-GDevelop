from pathlib import Path
import json, sys
def sums(waves):
 return {k:sum(w[k] for w in waves) for k in waves[0]} if waves else {}
def read(name):
 f=Path(name+'.log')
 lines=f.read_text().splitlines()
 events=[json.loads(l) for l in lines if l.startswith('{')]
 assert events,name
 result={'setup':next(x for x in events if x['event']=='prepared'),
   'ramp':[x for x in events if x['event']=='ramp']}
 for x in events:
  key=x['event']
  if key=='steady':
   y={k:v for k,v in x.items() if k not in {'event','listenerPoolAfter','samples'}}
   y['all']=sums(y['epochs'])
   cold=20000//x['tickMs']
   y['first20sBuckets']=sums(y['epochs'][:cold])
   y['after20sBuckets']=sums(y['epochs'][cold:])
   y['sampleCount']=len(x['samples'])
   result[key]=y
  elif key in {'cleanup','fault','membership','warmup'}:
   result[key]={k:v for k,v in x.items() if k!='event'}
 if not result.get('cleanup'):
  result['firstDiagnostic']=next((l for l in lines if l.startswith(('Error','AssertionError'))),None)
 return result
runs={name:read(name) for name in sys.argv[1:]}
for n in ('a','b','fault','drop-all'):
 if n in runs:assert 'cleanup' in runs[n],n
a,b=runs['a']['steady'],runs['b']['steady']
assert a['durable']['rolls']==b['durable']['rolls']==4500
assert b['peer']['received']==4500 and b['peer']['sent']==18000
assert not a['errors'] and not b['errors']
assert runs['fault']['fault']['resumed']==22 and runs['fault']['fault']['validRecoveredRolls']==runs['fault']['fault']['victimOwnedRooms']
assert runs['drop-all']['steady']['durable']['rolls']==150 and runs['drop-all']['steady']['peer']['sent']==0
out={'hosted':False,'newProviderCostUsd':0,'database':'PostgreSQL 17.12, disposable single cluster per run',
 'node':'24.22.3','unit':{'projection':5,'selectiveRouting':3},'runs':runs}
Path('results.json').write_text(json.dumps(out,separators=(',',':'))+'\n')
