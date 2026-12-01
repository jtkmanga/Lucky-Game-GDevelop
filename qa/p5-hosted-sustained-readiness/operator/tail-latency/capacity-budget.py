"""Offline capacity cost inputs, not provider pricing or a monthly forecast."""
from pathlib import Path
import sys,json
def measure(x):
 hours=x['verifiedMinimumSockets']*x['phaseLimit']/3600000
 counts={k:sum(w[k] for w in x['epochs']) for k in ['opportunities','completed']}
 bytes_ = {k:x['channels'][k] for k in ['pgReadBytes','pgWriteBytes','peerJsonFanoutBytes']}
 bytes_['playerWsPayloadBytes']=x['channels']['payload']['bytes']
 cpu= sum(x['listenersResource'][k] for k in ['cpuUserUs','cpuSystemUs'])/1e6
 return {'sockets':x['verifiedMinimumSockets'],'seconds':x['phaseLimit']/1000,
  'opportunitiesPerSecond': counts['opportunities']*1000/x['phaseLimit'],
  'playerHours':hours,'perMeasuredPlayerHourBytes':{k:round(v/hours) for k,v in bytes_.items()},
  'wsPerCompletedRollBytes':round(bytes_['playerWsPayloadBytes']/max(counts['completed'],1)),
  'listenerAverageLocalCores':round(cpu*1000/x['phaseLimit'],4),
  'listenerFinishRssBytes':x['listenersResource']['finishRssBytes'],
  'fixtureReceiptCap':200000,'receiptRateRequiredFor60MinAtThisCadence':counts['opportunities']*3600000//x['phaseLimit'],
  'unmeasured':['idle egress','database CPU','provider TLS/forwarding and rates','peak traffic beyond this cadence','long-term residency'] }
report={}
for n in sys.argv[1:]:
 rows=[json.loads(l) for l in Path(n+'.log').read_text().splitlines() if l.startswith('{')]
 x=next(e for e in rows if e['event']=='steady')
 assert rows[-1]['event']=='cleanup' and not x['errors']
 report[n]=measure(x)
print(json.dumps(report,separators=(',',':')))
