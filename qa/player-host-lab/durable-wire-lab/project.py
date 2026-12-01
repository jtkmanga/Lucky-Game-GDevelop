"""Conditional 31d illustration. Wire floor only, not a provider quote."""
import json
from pathlib import Path
here = Path(__file__).resolve().parent
run = json.loads((here / 'results.json').read_text())
settle = json.loads((here / '../v2/budget.json').read_text())['inputs']['pg']
rate = 34.0574 * 1.07 * 1.03
rows=[]
for vip in (0, .5, 1):
    rooms = 10000*((1-vip)/4 + vip/2)
    tps = rooms/10
    turns = int(tps*31*86400)
    settle_down = turns/65*(settle['pgDown'] + .01*773)/1e9
    settle_up = turns/65*settle['pgUp']/1e9
    allowed = (4-settle_down)*1e9/turns
    for arm in [{'batchSize':0,'pgUpBytesPerTurn':0,'pgDownBytesPerTurn':0,'clusterWalBytesPerTurn':0},*run['arms']]:
        batch=arm['batchSize']
        pg_up=arm['pgUpBytesPerTurn']*turns/1e9
        pg_down=arm['pgDownBytesPerTurn']*turns/1e9
        # Roll fanout stays 107 B * recipients, independent of mix at equal cadence.
        delivery=10000/10*31*86400*107/1e9
        bounds=[]
        for control_room,control_player in [(6000,600),(20000,1600)]:
            control=(rooms*control_room+10000*control_player)*31*24/1e9
            cpu30=.02+.03+.0002*tps
            rails=(cpu30*20+.32*10)*31/30 + (delivery+control+settle_up+pg_up)*.05
            bounds.append(round(rails*rate,2))
        rows.append(dict(vipPlayerShare=vip,batch=batch,turnsPerSecond=tps,turns=turns,
          allowedExtraPgDownBytesPerTurn=round(allowed,3),
          dbDownWithSettlementAnd1GBReserve=round(pg_down+settle_down+1,4),
          incrementalRailwayPublicPgUpGB=round(pg_up,4),localWalProjectionGB=round(arm['clusterWalBytesPerTurn']*turns/1e9,3),
          idealBatchFillMs=round((batch-1)/tps*1e3,2) if batch else None,
          conditionalRailwayThbRange=bounds))
assert all(r['dbDownWithSettlementAnd1GBReserve']>5 for r in rows if r['batch']==1)
assert all(r['dbDownWithSettlementAnd1GBReserve']>5 for r in rows if r['batch']==16 and r['vipPlayerShare']>=.5)
assert all(r['dbDownWithSettlementAnd1GBReserve']<5 for r in rows if r['batch']==32 and r['vipPlayerShare']<=.5)
print(json.dumps(dict(note='Excludes TLS, underfilled batches, storage retention, recovery, DB compute and non-modeled Auth. WAL generation is not retained disk.',rows=rows),indent=2))
