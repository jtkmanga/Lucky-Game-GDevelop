from pathlib import Path
import shutil,sys
src,catalog,out=map(Path,sys.argv[1:])
shutil.copytree(src,out/'runtime',dirs_exist_ok=False)
shutil.copytree(catalog,out/'catalog',dirs_exist_ok=False)
def change(file,pairs):
 p=out/file;s=p.read_text()
 for a,b in pairs:
  assert s.count(a)==1,(file,a,s.count(a))
  s=s.replace(a,b)
 p.write_text(s)
B='runtime/backend/railway/'
(out/'runtime/private-entry.cjs').write_text("throw Error('LOCAL_PROFILE_NOT_DEPLOYABLE');\n")
change('runtime/private-qa-contract.cjs',[
 (' const db=expected(x),keys=', " if(!loopback)throw Error('LOCAL_PROFILE_NOT_DEPLOYABLE');\n const db=expected(x),keys="),
 ('x.maxConnections!==100||x.maxRooms!==25','x.maxConnections!==1000||x.maxRooms!==250'),
 ("if(k!=='a'&&k!=='b')","if(!['a','b','c','d','e'].includes(k))")])
change('runtime/private-runtime-context.cjs',[("!['a','b'].includes(value.side)","!['a','b','c','d','e'].includes(value.side)")])
change('runtime/startup-admission.cjs',[('p.roster.length!==100','p.roster.length!==1000'),('new Set(p.roster).size!==100','new Set(p.roster).size!==1000'),('r.player_limit!==100||r.room_limit!==25','r.player_limit!==1000||r.room_limit!==250'),('players:100,rooms:25','players:1000,rooms:250')])
# Provenance/authority guards remain. Only local schema and transport capacity
# change; never increase the existing hosted artifact limits.
change(B+'secure-server.cjs',[
 ('const MAX_CONNECTIONS=50;','const MAX_CONNECTIONS=260;'),
 ('const OWNER_ID=crypto.randomUUID();','const OWNER_ID=crypto.randomUUID();globalThis.luckyLocalProbeOwner=OWNER_ID;'),
 ("const qa=require('../../private-runtime-context.cjs').get();",'''const qa=require('../../private-runtime-context.cjs').get();
if(!process.send||process.env.PORT!=='0'||new URL(qa.dsn).hostname!=='127.0.0.1'||
 new URL(qa.dsn).pathname!=='/lucky_catalog_qa'||Object.keys(process.env).some(k=>k.startsWith('RAILWAY_')))
 throw Error('LOCAL_PROFILE_NOT_DEPLOYABLE');''')])
change(B+'remote-room-feed.cjs',[('const MAX_OBSERVERS=64;','const MAX_OBSERVERS=260;')])
change('catalog/render-catalog.cjs',[
 ("!['postgres','lucky_catalog_qa'].includes(input.db)","input.db!=='lucky_catalog_qa'"),
 ('input.uids.length!==100','input.uids.length!==1000'),('new Set(input.uids).size!==100','new Set(input.uids).size!==1000')])
change('catalog/catalog-prepare.sql.in',[
 ('CHECK(player_limit=100)','CHECK(player_limit=1000)'),('CHECK(room_limit=25)','CHECK(room_limit=250)'),
 ('ordinal BETWEEN 1 AND 100','ordinal BETWEEN 1 AND 1000'),('slot BETWEEN 1 AND 500','slot BETWEEN 1 AND 3000'),
 ('WHERE NOT retired)>=25','WHERE NOT retired)>=250'),('generate_series(1,500)','generate_series(1,3000)'),
 (' 100,25,clock',' 1000,250,clock'),('BETWEEN 0 AND 18000','BETWEEN 0 AND 200000'),('used<18000','used<200000')])
