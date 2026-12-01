from pathlib import Path
import shutil,sys
src,out=map(Path,sys.argv[1:])
shutil.copytree(src,out)
def rep(f,a,b):
 p=out/f;s=p.read_text()
 if s.count(a)!=1:raise ValueError((f,a,s.count(a)))
 p.write_text(s.replace(a,b))
rep('runtime/private-qa-contract.cjs','x.maxConnections!==1000||x.maxRooms!==250','x.maxConnections!==2000||x.maxRooms!==500')
for a,b in [
 ('p.roster.length!==1000','p.roster.length!==2000'),('new Set(p.roster).size!==1000','new Set(p.roster).size!==2000'),
 ('r.player_limit!==1000||r.room_limit!==250','r.player_limit!==2000||r.room_limit!==500'),
 ('players:1000,rooms:250','players:2000,rooms:500')
]:rep('runtime/startup-admission.cjs',a,b)
rep('runtime/backend/railway/secure-server.cjs','MAX_CONNECTIONS=260','MAX_CONNECTIONS=440')
rep('runtime/backend/railway/remote-room-feed.cjs','MAX_OBSERVERS=260','MAX_OBSERVERS=440')
for a,b in [
 ('input.uids.length!==1000','input.uids.length!==2000'),('new Set(input.uids).size!==1000','new Set(input.uids).size!==2000')
]:rep('catalog/render-catalog.cjs',a,b)
for a,b in [
 ('CHECK(player_limit=1000)','CHECK(player_limit=2000)'),('CHECK(room_limit=250)','CHECK(room_limit=500)'),
 ('ordinal BETWEEN 1 AND 1000','ordinal BETWEEN 1 AND 2000'),('WHERE NOT retired)>=250','WHERE NOT retired)>=500'),
 (' 1000,250,clock',' 2000,500,clock')
]:rep('catalog/catalog-prepare.sql.in',a,b)
