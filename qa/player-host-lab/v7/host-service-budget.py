"""Host-only probe sensitivity; additive egress only. No active provider calls."""
import json
seats = 10_000
hosts = seats // 4  # All playing Free4; lobbies and VIP require their own cases.
month = 30 * 24 * 3600
THB_PER_GB = .05 * 34  # Pinned V4 scenario rates, not current metered billing.
rows = []
for host_interval in (30, 10, 5, 2):
    # Host probe substitutes for host keepalive; does not send both.
    extra_pings = round(hosts * month * (1/host_interval - 1/30))
    def egress(frame):
        baseline = seats * month / 30 * frame / 1e9
        extra = extra_pings * frame / 1e9
        return dict(baselineGb=round(baseline,3), additionalGb=round(extra,3), additionalThb=round(extra*THB_PER_GB,2))
    rows.append(dict(hostSeconds=host_interval,otherSeconds=30,extraPings=extra_pings,
                     plainFrame10B=egress(10), assumedTLS32B=egress(32)))
assert rows[0]['extraPings'] == 0
assert rows[-1]['plainFrame10B']['additionalGb'] == 30.24
print(json.dumps(dict(scope='30 days of 10K in active Free4 rooms; sensitivity only; excludes CPU and reuses V4 prices', rows=rows)))
