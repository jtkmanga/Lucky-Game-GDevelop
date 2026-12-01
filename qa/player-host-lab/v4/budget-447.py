"""Reprice only heartbeat inside V3 control input. No hosted usage or invoice claim."""
import json
from pathlib import Path
root = Path(__file__).resolve().parent
v3 = json.loads((root / '../v3/model.json').read_text())
yearmonth_s = 30 * 86400
ccu = 10_000
target = 447
thb_per_gb = .05 * 34
base = {}
for row in v3['rows']:
    if (row['peak'], row['avg'], row['secondsPerTurn'], row['control']) == (ccu, ccu, 10, 'v2-base'):
        for route in row['routes']:
            if route['policy'] == 'selective_wss':
                base[route['failedLinkShareAssumed']] = route['railwayThb']
assert set((0, .15, .30, 1)) <= base.keys()
slope = base[1] - base[0]
old_seat_control_gb = 1_600 * ccu * 720 / 1e9
variants = []
for name, heartbeat_frame_bytes in [('v3 unchanged', None), ('WS without TLS', 10), ('WS + one TLS record (modeled)', 32)]:
    heartbeat_gb = None if heartbeat_frame_bytes is None else ccu * yearmonth_s / 30 * heartbeat_frame_bytes / 1e9
    # Assumes all of the old per-seat control line was heartbeat. If signaling also
    # lives there, actual cost with identical inputs will be higher than this substitution.
    delta = 0 if heartbeat_gb is None else (heartbeat_gb - old_seat_control_gb) * thb_per_gb
    variants.append(dict(name=name, outboundHeartbeatGb=heartbeat_gb,
        estimatedThbAt15=round(base[.15]+delta, 2),
        estimatedThbAt30=round(base[.30]+delta, 2),
        maxFallbackSharePctUnderTarget=round(100*(target-base[0]-delta)/slope, 2)))
assert variants[0]['estimatedThbAt15'] == 447.36
assert variants[1]['outboundHeartbeatGb'] == 8.64 and variants[2]['outboundHeartbeatGb'] == 27.648
assert variants[1]['estimatedThbAt15'] < base[.15] < variants[2]['estimatedThbAt15']
print(json.dumps(dict(targetThb=target, players=ccu, billingDays=30, intervalSeconds=30,
    oldSeatControlGb=old_seat_control_gb, note='Local frame size plus modeled provider meter, pre-tax, conditional on Supabase Free; no guaranteed cost.',
    variants=variants), ensure_ascii=False))
