"""Reproduce WSS-first budget sensitivity, not an invoice or load result."""
from decimal import Decimal as D
import json
from pathlib import Path

src = json.loads(Path(__file__).with_name('model.json').read_text(), parse_float=D)
CAP = D('1000')
BOT_SELL = D('34.0574')  # Bank of Thailand, 2026-12-01
VAT = D('.07')           # conservative Thailand scenario; actual invoice may differ
FX_BUFFER = D('.03')     # planning allowance, not verified card fee

def baht(rail_usd, db_usd, days, fx):
    # Model's Railway terms are variable at this load (above the Hobby floor).
    return (rail_usd * D(days) / D(30) + db_usd) * BOT_SELL * (1 + VAT) * (1 + fx)

def supabase_gate(days):
    player_hours = D(10000) * 24 * days
    matches = player_hours * 3600 / D(4 * 10 * 65)
    return dict(days=days, projected_matches=int(matches),
                required_hours_per_mau_at_free_limit=str(round(player_hours/D(50000), 1)),
                per_match_budget_bytes_with_1gb_reserved=int(D(4_000_000_000)/matches))

def scenarios():
    rows=[]
    for v in src['rows']:
        if v['peak'] != 10000 or v['avg'] != 10000 or v['routes'][0]['failedLinkShareAssumed'] != 1:
            continue
        wss = next(r for r in v['routes'] if r['policy'] == 'selective_wss')
        rail_usd = wss['railwayThb'] / D(34)
        for days,fx in [(30,D(0)),(31,FX_BUFFER)]:
            for supa in [D(0),D(25)]:
                total=baht(rail_usd,supa,days,fx)
                rows.append(dict(days=days,fx_buffer=str(fx),seconds_per_turn=v['secondsPerTurn'],
                                 control=v['control'],railway_usd=str(round(rail_usd*D(days)/D(30),2)),
                                 supabase_plan_usd=int(supa),estimated_thb=str(round(total,2)),
                                 headroom_thb=str(round(CAP-total,2))))
    return rows

if __name__=='__main__':
    rows=scenarios()
    assert len(rows)==16
    assert all(D(r['estimated_thb'])>CAP for r in rows if r['supabase_plan_usd']==25)
    assert all(D(r['estimated_thb'])<CAP for r in rows if r['supabase_plan_usd']==0 and r['seconds_per_turn']==10)
    assert all(D(r['estimated_thb'])>CAP for r in rows if r['seconds_per_turn']==5)
    print(json.dumps(dict(note='Conditional model; not a billed amount or scale proof', rows=rows, free_quota_sensitivity=[supabase_gate(d) for d in (30,31)]),indent=2))
