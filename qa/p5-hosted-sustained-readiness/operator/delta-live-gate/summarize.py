from pathlib import Path
import sys,json
def summarized(name):
 lines=Path(name+'.log').read_text().splitlines()
 objs=[json.loads(l) for l in lines if l.startswith('{')]
 out={'ramp':[]}
 for x in objs:
  key=x['event']
  if key=='checkout':continue
  y={k:v for k,v in x.items() if k not in {'event','listenerPoolAfter','samples'}}
  if key=='steady':
   waves=y['epochs']
   y['total']={k:sum(z[k] for z in waves) for k in waves[0]}
   y['sampleCount']=len(x['samples'])
  if key=='ramp':out[key].append(y)
  else:out[key]=y
 if 'cleanup' not in out:
  out['rawFirstError']=next((l for l in lines if l.startswith(('Error','AssertionError'))),None)
 return out
r={k:summarized(k) for k in sys.argv[1:]}
data={'providerCostUsd':0,'hosted':False,'postgres':'17.12','runs':r,
 'cappedCodecSynthetic':json.loads(Path('capped-size.json').read_text())}
Path('results.json').write_text(json.dumps(data,separators=(',',':'))+'\n')
for k,d in r.items():
 print(k,'cleanup',bool(d.get('cleanup')),'ramp',d['ramp'][-1]['sockets'] if d['ramp'] else None)
 if 'steady' in d:
  x=d['steady']
  print({i:x[i] for i in ['total','projection','peer','rollToAllFourMs','durable','awards','pgServerToListenersBytes','pgListenersToServerBytes','listenersResource','checkoutErrorsDuring','rematches','errors']})
 if 'failure' in d:print(d['failure'])
