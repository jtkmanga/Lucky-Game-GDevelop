"""Conditional 31-day projection from local PG wire observations."""
import json
from pathlib import Path
p=Path(__file__).resolve().parent
data=json.loads((p/'results.json').read_text())
period=31*86400
fx=34.0574*1.07*1.03
rows=[]
for arm in data['variants'] + json.loads((p/'checkpoint32.json').read_text())['variants']:
    tps=arm['tps']
    turns=tps*period
    rooms=tps*10
    ack=arm['pgDownPerTurn']*turns/1e9
    up=arm['pgUpPerTurn']*turns/1e9
    # Use prior signed-receipt fan-out, not the unsigned fixture's payload.
    wss=10000/10*period*107/1e9
    cpu=.02+.03+.0002*tps
    ram=.32
    total=[]
    for cr,cp in [(6000,600),(20000,1600)]:
        control=(rooms*cr+10000*cp)*31*24/1e9
        total.append(round(fx*((cpu*20+ram*10)*31/30+(.05*(wss+control+up))),2))
    rows.append(dict(tps=tps,holdMs=arm['holdMs'],checkpointEvery=arm['checkpointEvery'],turns=turns,ackGb=round(ack,3),pgUpGb=round(up,3),
      remainingUnder3Gb=round(3-ack,3),remainingUnder5Gb=round(5-ack,3),
      illustrativeWith1GbForOther=round(ack+1,3),
      ackGbTwoWritersSameFlushRateEach=round(ack*2,3),
      projectedRailwayThbIfSupabaseFree=total))
print(json.dumps({'scope':'ACK includes fixture terminal transaction; no Auth, rank, resume, connections/TLS or meter calibration. Costs reuse assumed CPU/RAM/rate and replace old settlement upload with batched upload. Two writers is sensitivity only. Not bills or load proof.', 'rows':rows},indent=2))
