"""Split-session egress sensitivity; conditional scenario, not a fit claim."""
from pathlib import Path
import json
p=Path(__file__).resolve().parent
e=json.loads((p/'lease-results.json').read_text())
sec=31*86400
hours=10000*sec/3600
lease=hours/e['ttlHoursForModeledProof']
floor_http=1843  # Earlier measured loopback PKCE final response. Not a Google sign-in.
previous_fixed=3.067769
models=[]
for replicas in (1,2,4):
    poll=replicas*sec/5*e['idlePoll']['pgDown']/1e9
    issue_bind=lease*(e['issue']['pgDown']+e['reconnect']['pgDown'])/1e9
    reauth_http=(lease-50000)*floor_http/1e9 # first 50k sign-ins are already covered in previous_fixed
    model=previous_fixed+poll+issue_bind+reauth_http
    models.append(dict(replicas=replicas,pollGb=round(poll,6),issuePlusBindGb=round(issue_bind,6),
                       addedAuthHttpGb=round(reauth_http,6),totalGb=round(model,6)))
assert all(x['totalGb']>=5 for x in models)
print(json.dumps(dict(hours=hours,leaseHours=e['ttlHoursForModeledProof'],minimumLeaseIssuesAtFullUtilization=lease,
                      fixedWithoutRefreshGb=previous_fixed,models=models,
                      notes='Assumes PG in Supabase, 5s polls, fixture final HTTP reauth response only, no partial sessions, no outage or rechecks. Does not measure upstream revocation or bill.'),indent=2))
