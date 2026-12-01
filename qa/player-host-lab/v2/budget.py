"""Measured-input sensitivity. May not be used as a hosted quote."""
import json
from pathlib import Path
from argparse import ArgumentParser

p = ArgumentParser()
p.add_argument("old", type=Path, help="Previous Railway/Supabase cost scenario file")
p.add_argument("--out", type=Path)
args = p.parse_args()
root = Path(__file__).resolve().parent
js = lambda f: json.loads((root / f).read_text())
network = js("integrated.json")["rows"]
authority = js("capacity.json")
idle = js("idle-turn.json")
pg = js("pg-smoke.json")["outcomes"][0]
historical = json.loads(args.old.read_text())["rows"]
ws, direct, turn_clean, turn_mobile = [row["steady"] for row in network]
per_turn = lambda row, key: row["wss"][key] / row["turns"]
ra_h, thb, usd_budget = 720, 34, 350 / 34
seconds = ra_h * 3600
cpu_usd, ram_usd, out_usd = 20, 10, .05
rail_hobby, turn_included, db_planning, db_quota = 5, 1000, 4, 5
gb = lambda b: b / 1e9
steady_bytes = per_turn(direct, "down")
fallback_bytes = per_turn(ws, "down")
relay_extra_wss_bytes = max(0, per_turn(turn_mobile, "down") - steady_bytes)
relay_move_bytes = turn_clean["relayUdp"]["turnDown"] / turn_clean["turns"]
relay_idle_bps = idle["turnDownBytesSecPerLink"]
db_first = pg["finalizationFirst"]

def calculate(peak, fraction, active_s, relay_share, fallback, reduced_control=False):
    avg = peak * fraction
    rooms = avg / 4
    tps = rooms / active_s
    turns = tps * seconds
    matches = turns / pg["turns"]
    # Use a ceiling above the authority-only measured CPU; network/other core and
    # RSS are placeholders, not confirmed with connections at peak.
    cores = .02 + .03 * avg / 10000 + tps * max(.00020, authority["cpuMsPerAction"] / 1000)
    ram = .08 + .24 * peak / 10000
    if reduced_control:
        # A future target, not measured: longer-lived links, less signaling, avoid WSS echo polling.
        control = gb((rooms * 6000 + avg * 600) * ra_h)
    else:
        control = gb((rooms * 20000 + avg * 1600) * ra_h)
    play_b = steady_bytes + fallback * (fallback_bytes - steady_bytes) + min(1, relay_share) * relay_extra_wss_bytes * (1 - fallback)
    wss = gb(turns * play_b)
    # Dual-relay client-facing recorded byte rate. Conservative addition of idle
    # and burst; the short burst counter may already include some keepalives.
    relay = gb((rooms * 3 * relay_idle_bps * seconds + turns * relay_move_bytes) * relay_share)
    db_up = gb(matches * db_first["pgUp"])
    db_down = gb(matches * db_first["pgDown"])
    auth_readback_down = gb(matches * .01 * pg["newConnectionReadbackAfterHandshake"]["pgDown"])
    compromise = db_down + auth_readback_down
    rail_compute = cores * cpu_usd + ram * ram_usd
    railway = max(rail_hobby, rail_compute + (control + wss + db_up) * out_usd)
    relay_charge = max(0, relay - turn_included) * out_usd
    gb_daily_json = gb(matches / 30 * pg["storedJsonbBytes"])
    return {
      "peak":peak, "avg":avg, "cadenceSecondsPerRoom":active_s, "relayTrafficShare":relay_share, "fallbackTurnShare":fallback,
      "reducedControlTargetNotMeasured":reduced_control, "turns":turns, "matchEstimate":matches,
      "cpuCoresAssumed":cores, "ramGbAssumed":ram, "railwayWssGb":wss, "railwayOtherControlGbAssumed":control, "railwayPgSendGb":db_up,
      "railwayUsd":railway, "turnGb":relay, "turnUsdExample":relay_charge,
      "dbResultReadGb":db_down, "dbResultPlusOnePercentReadbacksGb":compromise,
      "dbAuthAndLeaderboardHeadroomTo4Gb":db_planning-compromise, "dbAtLeastUncachedReadableUnder5Gb":compromise<db_quota,
      "dbOneDayResultJsonbGbBeforePageIndexAndOtherTables":gb_daily_json,
      "combinedConditionalSupabaseFreeThb":(railway + relay_charge) * thb,
      "headroomForUnknownCostsThb":(usd_budget - railway - relay_charge) * thb
    }

rows = []
for peak in (100, 1000, 5000, 10000):
    for frac in (1, .25):
        old = next(d for d in historical if d["peak"]==peak and d["fraction"]==frac)
        rows.append({"peak":peak, "avg":peak*frac, "legacyRailwayOnlyThb":old["railwayHobbyThb"],"legacyProjectedPgDownGb":old["pgDownGb"],
         "variants":[calculate(peak,frac,s,r,f,thin) for s in (10,5) for r in (.15,1)
          for f in (0,.05) for thin in (False,True)]})
out = {"notice":"Actual loopback per-event inputs, projected demand and prices. No new usage, public device, hosted rate, or validated cost.", 
       "inputs":{"tlsTurnServerOutHybrid":steady_bytes,"tlsTurnServerOutCentral":fallback_bytes,"expeditedWssExtraPerShapedTurn":relay_extra_wss_bytes,
                 "relayClientFacingBurstDownPerTurn":relay_move_bytes,"relayIdleDownBpsPerLink":relay_idle_bps,
                 "pg":db_first,"storedJsonbBytes":pg["storedJsonbBytes"]},
       "unknown":["Real access/network/TURN ratios", "signaling and heartbeat", "TLS memory and CPU at peak, HA, bursts",
                  "Supabase Auth/leaderboard/VIP/quota state/DB disk and retention", "tax and optional provider plan fees"],
       "rows":rows}
render = json.dumps(out,separators=(",",":"),ensure_ascii=False)
if args.out:
    args.out.write_text(render+"\n")
else:
    print(render)
