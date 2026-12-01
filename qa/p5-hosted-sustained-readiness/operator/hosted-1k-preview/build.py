from pathlib import Path
from sys import argv
import re,json,shutil,hashlib
src,catalog,out=map(Path,argv[1:])
here=Path(__file__).parent
runtime=out/'runtime'
for p,want in {
 src/'backend/railway/secure-server.cjs':'0d269be6e1f030037296a47094ae2e7fb4de4e4cddd452c62ab49488844b6903',
 src/'backend/railway/remote-room-feed.cjs':'57d8212d86cc40fefa31d86ae3fb4106271b63a5d0c1a5229e4db288de071d9f',
 catalog/'catalog-prepare.sql.in':'620cbd12a4459877c3b1aee7d84c8c9007f8150693245852b9be0db0f9cf7b2d'
}.items():
 if hashlib.sha256(p.read_bytes()).hexdigest()!=want:raise ValueError('Pilot input digest changed: '+str(p))
shutil.copytree(src,runtime)
shutil.copytree(catalog,out/'catalog')
def change(p,a,b):
 s=p.read_text();assert s.count(a)==1,(p,a,s.count(a));p.write_text(s.replace(a,b))
for f in ('envelope.cjs','guard.cjs','private-entry.cjs','pilot-runner.cjs'):
 shutil.copy2(here/f,runtime/f)
# Old local/100-player entrypoints must not be packaged as launch options.
for f in ('private-runner.cjs','private-qa-contract.cjs'):
 (runtime/f).unlink()
run=(here/'run-id.txt').read_text().strip()
assert re.fullmatch(r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}',run)
p=runtime/'compiled-run.json';d=json.loads(p.read_text())
d['run']=run;d['role']='lg_p5p_'+run.replace('-','')[:24]
p.write_text(json.dumps(d,indent=2)+'\n')
server=runtime/'backend/railway/secure-server.cjs'
change(server,"""if(!process.send||process.env.PORT!=='0'||new URL(qa.dsn).hostname!=='127.0.0.1'||
 new URL(qa.dsn).pathname!=='/lucky_catalog_qa'||Object.keys(process.env).some(k=>k.startsWith('RAILWAY_')))
 throw Error('LOCAL_PROFILE_NOT_DEPLOYABLE');""","if(!qa.guard||qa.m.releaseSha!==process.env.RAILWAY_GIT_COMMIT_SHA)throw Error('PILOT_PRIVATE_ENTRY_REQUIRED');")
change(server,';globalThis.luckyLocalProbeOwner=OWNER_ID;',';')
change(server,'const scopeExpired=()=>(Date.now()>=qa.m.intake);','const scopeExpired=()=>(Date.now()>=qa.m.intake||qa.guard.cause!==null);')
# Deliberately preserve TLS and existing scoped probe. Measure cap values from
# the marker before starting service, not merely from launcher claims.
p=runtime/'startup-admission.cjs'
change(p,'m.player_limit,m.room_limit,','m.player_limit,m.room_limit,m.lifetime_limit,m.receipt_limit,')
change(p,'r.player_limit!==1000||r.room_limit!==250','r.player_limit!==1000||r.room_limit!==250||r.lifetime_limit!==500||r.receipt_limit!==12000')
p=out/'catalog/catalog-prepare.sql.in'
change(p,' room_limit smallint NOT NULL CHECK(room_limit=250),',' room_limit smallint NOT NULL CHECK(room_limit=250),\n lifetime_limit int NOT NULL DEFAULT 500 CHECK(lifetime_limit=500),\n receipt_limit int NOT NULL DEFAULT 12000 CHECK(receipt_limit=12000),')
change(p,'slot BETWEEN 1 AND 3000','slot BETWEEN 1 AND 500')
change(p,'generate_series(1,3000)','generate_series(1,500)')
change(p,'BETWEEN 0 AND 200000','BETWEEN 0 AND 12000')
change(p,'used<200000','used<12000')
change(p,"1000,250,clock+interval '69 minutes',clock+interval '69 minutes 5 seconds'","1000,250,to_timestamp(@INTAKE@::bigint/1000.0),to_timestamp(@EXPIRY@::bigint/1000.0)")
p=out/'catalog/render-catalog.cjs'
change(p,"input.db!=='lucky_catalog_qa'","input.db!=='postgres'||input.run!==require('../runtime/compiled-run.json').run")
change(p,' const tokens={DB:',""" if(action==='prepare'&&(!Number.isSafeInteger(input.intake)||!Number.isSafeInteger(input.expiry)||
    input.expiry-input.intake!==5000||input.intake<=Date.now()+120000||input.intake>Date.now()+780000))
  throw Error('PILOT_CATALOG_WINDOW_REFUSED');
 const tokens={INTAKE:input.intake,EXPIRY:input.expiry,DB:""")
