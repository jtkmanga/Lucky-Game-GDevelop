"""Unknown billing boundary: recalc only WSS packet bytes, holding everything else constant."""
import json
from pathlib import Path
p=Path(__file__).parent
v=json.loads((p/'model.json').read_text())
rows=[]
for r in v['rows']:
 if r['secondsPerTurn']!=10 or r['routes'][0]['failedLinkShareAssumed']!=.15:
    continue
 for q in r['routes'][1:3]: # functional WSS and capped TURN
    # If the meter counts plaintext before edge TLS, packet size is 85, not 107.
    # Keep control, DB, relay, and compute terms unchanged.
    difference_gb=q['railwayRollDownGb']*(1-85/107)
    alternative_rail=max(170,q['railwayThb']-difference_gb*.05*34)
    rows.append(dict(avg=r['avg'],profile=r['control'],policy=q['policy'],
      afterTlsEstimateThb=q['cashEstimateConditionalSupabaseFreeThb'],
      ifMeasuredBeforeTlsThb=alternative_rail+q['turnThb'],
      modeledWssDifferenceGb=difference_gb))
print(json.dumps({"notice":"hypothetical Railway billing boundary, not measured", "rows":rows},separators=(",",":")))
