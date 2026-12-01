"""Token refresh sensitivity from loopback fixture, not a hosted usage result."""
import json
from pathlib import Path
p=Path(__file__).resolve().parent
prev=p/'../control-egress-qa/model.json'
if not prev.exists():
    prev=p/'../control-egress-dot/model.json'
baseline=json.loads(prev.read_text())
fixed=baseline['scenarios'][1]['noRefreshTotalGB']  # Retain old non-refresh allowances conservatively.
hours=baseline['playerHours']
items=json.loads((p/'results.json').read_text())['httpMetrics']
rows=[]
for item in items:
    if not item['label'].endswith('refresh_token'):
        continue
    b=item['wireBytes']
    rows.append(dict(encoding=item['encoding'], fixtureHttpResponseBytes=b,
        hourlyRefreshGb=round(b*hours/1e9,4),
        totalWithOtherControlGb=round(fixed+b*hours/1e9,4),
        maxRefreshCallsUnder5Gb=int((5-fixed)*1e9/b),
        requiredMeanHoursBetweenRefreshAt5Gb=round(hours/((5-fixed)*1e9/b),3)))
assert all(i['totalWithOtherControlGb']>5 for i in rows)
print(json.dumps(dict(fixedNonRefreshScenarioGb=fixed, rows=rows, notes='Do not increase expiry to meet this envelope; measure actual hosted refresh behavior before accepting either budget.'),indent=2))
