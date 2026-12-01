"""Reproducible measured-input scenarios; NOT billing forecast. Python stdlib."""
import json,pathlib,sys
def project(d):
 s=d['scenario']; H=s['hoursPerMonth']; ex=s['thbPerUSD']; budget=350/ex
 rows=[]
 for count,a in d['anchors'].items():
  n=int(count)
  tx=a['publicRailwayGbHour'] if 'publicRailwayGbHour' in a else n*(a['wsMbPlayerHour']+a['pgUpMbPlayerHour'])/1000
  free_share=s['supabaseFreeUncachedGb']/(H*n*a['pgDownMbPlayerHour']/1000)
  for f in s['meanFractions']:
   cpu=s['cpuUsd']*(s['idleCpuAssumed']+(a['cpu']-s['idleCpuAssumed'])*f)
   ram=s['ramUsd']*a['ram']
   egress=tx*H*f
   w=egress*s['railwayPublicGbUsd']
   raw=cpu+ram+w
   rows.append(dict(peak=n,mean=n*f,fraction=f,baselineAvgCores=a['cpu'],cpuUsd=cpu,ramUsd=ram,railwayEgressGb=egress,railwayEgressUsd=w,
     railwayMeteredUsd=raw,railwayHobbyUsd=max(s['railwayHobbyMinUsd'],raw),railwayHobbyThb=ex*max(s['railwayHobbyMinUsd'],raw),
     pgDownGb=n*a['pgDownMbPlayerHour']*H*f/1000,scopeRolls=a['rollsHour']*H*f,
     dbFreeMeanCcuIfAllQuotaAvailable=n*free_share))
  a['railwayBudgetMaxFraction']=min(1,max(0,(budget-(s['cpuUsd']*s['idleCpuAssumed']+s['ramUsd']*a['ram']))/(s['cpuUsd']*(a['cpu']-s['idleCpuAssumed'])+tx*H*s['railwayPublicGbUsd'])))
  a['railwayOnlyMaxAverageCcu']=n*a['railwayBudgetMaxFraction']
 # Evidence cost allocation check is separate from the modeled estimates.
 v=d['actualSoak']['usd'];assert abs(v['a']+v['b']+v['runner']-v['thisRun'])<1e-8
 assert len(rows)==len(d['anchors'])*len(s['meanFractions'])
 for n in d['anchors']:
  a=[r for r in rows if r['peak']==int(n)]
  assert all(r['railwayHobbyUsd']>=s['railwayHobbyMinUsd'] for r in a)
  assert a[0]['railwayHobbyUsd']>=a[1]['railwayHobbyUsd']>=a[2]['railwayHobbyUsd']
 return dict(rows=rows,anchorLimits={n:{'railwayOnlyMaxAverageCcu':a['railwayOnlyMaxAverageCcu']} for n,a in d['anchors'].items()},
   observedUSD={'game':v['a']+v['b'],'runner':v['runner'],'combined':v['thisRun'],
      'repeatAsIfPerHourGameUsd30d':(v['a']+v['b'])*H,'repeatAsIfPerHourRunnerUsd30d':v['runner']*H})
if __name__=='__main__':
 print(json.dumps(project(json.loads(pathlib.Path(sys.argv[1]).read_text())),indent=2))
