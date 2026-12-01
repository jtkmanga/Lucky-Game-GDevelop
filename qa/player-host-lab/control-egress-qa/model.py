"""Control-plane sensitivity only; no hosted quota or price proof."""
import json
from pathlib import Path
p=Path(__file__).resolve().parent
m={x['label']:x for x in json.loads((p/'results.json').read_text())['ops']}
batch=json.loads((p/'../group-commit-qa/projection.json').read_text()) if (p/'../group-commit-qa/projection.json').exists() else json.loads((p/'../p2p-lucky-lab/group-commit-qa/projection.json').read_text())
b=next(x for x in batch['rows'] if x['tps']==375 and x['checkpointEvery']==32)
sec=31*86400
maus=50000
players=10000
vip=players//2
rounds=65*10
seat_joins=sec*players/rounds
vip_seat_joins=sec*vip/rounds
vip_pairs=vip_seat_joins/2
player_hours=players*sec/3600
auth_body=m['join_identity_existing_profile']['syntheticAuthBodyBytes']
score=m['score_own_ledger_page_20_fixture']['pgDown']
rank=m['rank_top_50']['pgDown']
resume=m['resume_cold_uid_plus_lease_snapshot']['pgDown']
admin=m['admin_room_counts']['pgDown']
pair=m['vip_pair_lock_eligible']['pgDown']
def plan(label, remote, refresh, daily_ranks, warm, cold, precheck_each_vip_seat):
    # distinct from browser refresh, count gateway /user including reconnects.
    a={'gameAckAndSettle':b['ackGb']*1e9,
       'gatewayUserSyntheticBody':remote*auth_body,
       'googleFlowAssumption':maus*6000,
       'browserRefreshAssumption':refresh*2500,
       'profile':maus*m['first_identity_new_profile']['pgDown'],
       'vipPairBooleanOnly':pair*vip_pairs,
       'vipInitialOrEachSeat':m['vip_eligibility']['pgDown']*(vip_seat_joins if precheck_each_vip_seat else warm/2),
       'ranking':rank*daily_ranks*31,
       'scoreRead':score*maus,
       'adminCounts':admin*60*31,
       'coldResume':resume*cold}
    total=sum(a.values())/1e9
    nonrefresh=total-a['browserRefreshAssumption']/1e9
    return {'label':label,'egressGB':{k:round(v/1e9,6) for k,v in a.items()},'totalGB':round(total,6),
            'noRefreshTotalGB':round(nonrefresh,6),
            'availableForHourlyRefreshBytesPerResponseAt5GB':max(0,round((5-nonrefresh)*1e9/player_hours,2)),
            'measuredRailwayCostPriorRangeExcludesControlPlane':b['projectedRailwayThbIfSupabaseFree']}
rows=[
 plan('per_match_remote_and_vip_precheck',seat_joins,250000,maus,seat_joins,50000,True),
 plan('target_bounded_gateway_and_refresh_not_achieved',151860,250000,2880,100000,50000,False),
 plan('same_but_hourly_browser_refresh',151860,player_hours,2880,100000,50000,False),
]
assert rows[0]['totalGB']>5 and rows[1]['totalGB']<5 and rows[2]['totalGB']>5
print(json.dumps(dict(scenarios=rows,seatJoinsIfPerMatch=round(seat_joins),vipPairs=round(vip_pairs),
 playerHours=player_hours,minimumMeanHoursPerMau=player_hours/maus,
 currentPlan5Gb='uncached shared across organization; positive scenario not a capacity proof',rawRefreshAsAssumptionBytes=2500),indent=2))
