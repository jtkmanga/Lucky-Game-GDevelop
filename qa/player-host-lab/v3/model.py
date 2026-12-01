"""Thai rollout sensitivity using V2 and V3 local meters. Not a provider quote."""
import json
from pathlib import Path

root = Path(__file__).resolve().parent
load = lambda x: json.loads((root/x).read_text())
v2 = load("../v2/budget.json")["inputs"]
bench = load("fanout.json")["results"]
fanout = {r["extraPeers"]:r["outBytesPerTurn"] for r in bench}
assert fanout=={0:107,1:214,2:321,3:428}
seconds=30*24*3600
h=seconds/3600
thb=34
cap=350/thb
gb=lambda x:x/1e9

def scenario(peak, avg, secs, failed, profile, policy):
    rooms=avg/4
    tps=rooms/secs
    turns=tps*seconds
    matches=turns/65  # local settled match length, not field cadence
    # A retained 0.32 GB at peak 10K and CPU slope are planning assumptions,
    # not a Bench extrapolation. All policies retain the authority and sockets.
    ram=.08+.24*peak/10000
    cores=.02+.03*avg/10000+.0002*tps
    control=gb((rooms*(6000 if profile=="thin" else 20000)+avg*(600 if profile=="thin" else 1600))*h)
    pg_up=gb(matches*v2["pg"]["pgUp"])
    pg_down=gb(matches*(v2["pg"]["pgDown"]+.01*773))  # finalization + example 1% lookup
    max_turn_gb=gb(rooms*3*v2["relayIdleDownBpsPerLink"]*seconds+turns*v2["relayClientFacingBurstDownPerTurn"])
    # failed is a share of all possible peer fan-out copies AND of connected link-hours
    # only within this uniform-rate scenario. Measure separately in rollout.
    relay_share, wss_share, unserved=0.,0.,0.
    if policy=="direct_only":
        unserved=failed
    if policy=="selective_wss":
        wss_share=failed
    if policy=="cloudflare_overage_risk":
        relay_share=failed
    if policy=="guarded_turn_then_selective_wss":
        # 70% of 1000 free; other products/teams in the same account reduce this.
        relay_share=min(failed,700/max_turn_gb)
        wss_share=failed-relay_share
    relay_gb=relay_share*max_turn_gb
    repair_extra= v2["expeditedWssExtraPerShapedTurn"] * relay_share  # V2 scenario, not a guarantee
    payload=gb(turns*(fanout[0]+3*wss_share*(fanout[1]-fanout[0])+repair_extra))
    rails=max(5.,cores*20+ram*10+(control+payload+pg_up)*.05)
    relay_usd=.05*max(0.,relay_gb-1000)
    no_extra = cores*20+ram*10+(control+pg_up+gb(turns*fanout[0]))*.05
    extra_100=gb(turns*3*(fanout[1]-fanout[0]))*.05
    wss_limit=(cap-no_extra)/extra_100
    return dict(policy=policy, failedLinkShareAssumed=failed, turnLinkShare=relay_share, wssExtraLinkShare=wss_share,
      unservedLinkShare=unserved, cashEstimateConditionalSupabaseFreeThb=(rails+relay_usd)*thb,
      railwayThb=rails*thb, turnThb=relay_usd*thb, turnGb=relay_gb, railwayRollDownGb=payload,
      railwayOtherControlGb=control, railwayDbUploadGb=pg_up, pgDownWithOnePercentLookupGb=pg_down,
      cpuAssumed=cores, ramGbAssumed=ram, canFitIdealDirectBeforeTax=no_extra<=cap,
      maxExtraWssShareUnder350BeforeTax=max(0.,min(1.,wss_limit)) if wss_limit>=0 else None,
      maxRollPlusSignalGbAfterComputeAndDbBeforeTax=max(0.,(cap-cores*20-ram*10)/.05-pg_up))

rows=[]
for peak, avg in ((10000,2500),(10000,10000)):
    for secs in (10,5):
        for profile in ("v2-base","thin"):
            for share in (0,.05,.15,.30,.50,1):
                policies=("direct_only","selective_wss","guarded_turn_then_selective_wss","cloudflare_overage_risk")
                rows.append(dict(peak=peak,avg=avg,secondsPerTurn=secs,control=profile,
                    routes=[scenario(peak,avg,secs,share,profile,p) for p in policies]))
out={"claim":"Lab coefficients plus assumptions, not Thai field data. Conditional on Supabase Free eligibility. Excludes taxes, billing-plan changes, HA, unmeasured Auth/DB/account products and public testing.", "rows":rows}
print(json.dumps(out,separators=(",",":"),ensure_ascii=False))
