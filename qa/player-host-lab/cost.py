"""Planning sensitivity, not a provider-calibrated forecast. Decimal GB."""
import argparse
import json
from pathlib import Path

p = argparse.ArgumentParser()
p.add_argument("baseline", type=Path, help="prior Railway cost-model scenarios.json")
a = p.parse_args()
baseline = json.loads(a.baseline.read_text())["rows"]

HOURS = 720
SECS = HOURS * 3600
FX = 34
CPU = 20
RAM = 10
EGRESS = .05
TURN_FREE_GB = 1000  # External provider example, not selected
FLOOR_USD = 5  # Railway Hobby hypothetical comparator, not upgrade
ROOM_SIZE = 4
COST_CAP = 350 / FX

def model(peak, fraction, seconds_per_turn, relayed, mode):
    avg = peak * fraction
    tps = (avg / ROOM_SIZE) / seconds_per_turn
    turns = tps * SECS
    # These are design assumptions; transport test has no measurement of wide-area traffic.
    # One link negotiation/replacement budget per room-hour, plus 1,600 outgoing bytes per connected player-hour.
    signal_gb = (avg / ROOM_SIZE * 20000 + avg * 1600) * HOURS / 1e9
    auth_b_per_turn = {"pure": 0, "hybrid_compact_target": 256, "hybrid_http_illustration": 640}[mode]
    authority_gb = auth_b_per_turn * turns / 1e9
    # Upper allowance over the offline signer benchmark. No actual hosted measurement.
    cores = .02 + avg / 10_000 * .03 + (tps * .00020 if mode != "pure" else 0)
    gb_ram = .08 + peak / 10_000 * (.24 if mode != "pure" else .12)
    compute_usd = cores * CPU + gb_ram * RAM
    railway_metered = compute_usd + EGRESS * (signal_gb + authority_gb)
    railway_usd = max(FLOOR_USD, railway_metered)
    # Per-turn aggregate activity across three links. Includes illustrative wire allowance.
    rtc_b = 1100 if mode == "pure" else 1400
    keepalive_bps_link = 25
    direct_to_peer_gb = (turns * rtc_b + avg / ROOM_SIZE * 3 * keepalive_bps_link * SECS) / 1e9
    # Formula uses relayed *bytes*, not the fraction of players on TURN. Set to two for double relay sensitivity externally.
    relay_gb = direct_to_peer_gb * relayed
    market_turn_usd = EGRESS * max(0, relay_gb - TURN_FREE_GB)
    # All-billed proxy for self-hosted public egress. Relay CPU/RAM NOT included here.
    all_billed_turn_egress_only = relay_gb * EGRESS
    # Only an illustrative finalization response; no checkpoints/readbacks/Auth/leaderboards/TLS.
    match_finishes = turns / 80
    db_settlement_floor_gb = (match_finishes * 192 / 1e9 if mode != 'pure' else None)
    retention_day_raw_gb = (match_finishes / 30 * 64 / 1e9 if mode != 'pure' else None)
    return dict(peak=peak, avg=avg, secPerTurn=seconds_per_turn, relayedByteFraction=relayed, mode=mode,
                tps=tps, cores=cores, ramGb=gb_ram, computeUsd=compute_usd, signalGb=signal_gb,
                authorityGb=authority_gb, railwayMeteredUsd=railway_metered, railwayUsd=railway_usd,
                illustrativeTurnGb=relay_gb, illustrativeTurnUsd=market_turn_usd,
                turnIfAllBytesBilledEgressOnlyUsd=all_billed_turn_egress_only,
                combinedThb=(railway_usd+market_turn_usd)*FX,
                maxRelayFractionUnder350Example=max(0,min(1,(TURN_FREE_GB+(COST_CAP-railway_usd)/EGRESS)/direct_to_peer_gb)) if railway_usd<=COST_CAP else None,
                maxAuthorityBytesPerTurnUnder350NoRelay=max(0,(COST_CAP-compute_usd-EGRESS*signal_gb)*1e9/(EGRESS*turns)),
                dbSettlementResponseOnlyGb=db_settlement_floor_gb, estimatedMatchFinishes=match_finishes,
                rawOneDayIdempotencyRowGb=retention_day_raw_gb)

rows=[]
for peak in (100, 1000, 5000, 10000):
 for avg in (1, .25):
    existing=next(r for r in baseline if r["peak"]==peak and r["fraction"]==avg)
    for seconds in (10, 5):
      rows.append({"peak":peak,"avg":peak*avg,"secPerTurn":seconds,
        "currentRailwayOnlyThb":existing["railwayHobbyThb"],
        "currentPgDownGb":existing["pgDownGb"],
        "currentIsUnmatchedWorkload":True,
        "candidateScenarios":[model(peak,avg,seconds,f,mode)
          for mode in ("pure","hybrid_compact_target","hybrid_http_illustration")
          for f in (0,.05,.15,1)]})
print(json.dumps({"assumptionDate":"2026-12-01","fxThbPerUsd":FX,"hours":HOURS,
  "notHostedForecast":True,"excluded":["tax","provider minimum for relay","Supabase plan or overage","artifact downloads",
  "web assets","address privacy opt-in forcing relay","HA compute","DB checkpoint and WAL","HTTP fallback/abuse/mobile churn"],
  "rows":rows},indent=2))
