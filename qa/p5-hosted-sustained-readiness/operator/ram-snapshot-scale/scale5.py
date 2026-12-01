from pathlib import Path
import shutil,sys
src,out=map(Path,sys.argv[1:])
shutil.copytree(src,out)
def rep(f,a,b):
 p=out/f;s=p.read_text()
 if s.count(a)!=1:raise ValueError((f,a,s.count(a)))
 p.write_text(s.replace(a,b))
rep('runtime/private-qa-contract.cjs','x.maxConnections!==1000||x.maxRooms!==250','x.maxConnections!==5000||x.maxRooms!==1250')
for a,b in [
 ('p.roster.length!==1000','p.roster.length!==5000'),('new Set(p.roster).size!==1000','new Set(p.roster).size!==5000'),
 ('r.player_limit!==1000||r.room_limit!==250','r.player_limit!==5000||r.room_limit!==1250'),
 ('players:1000,rooms:250','players:5000,rooms:1250')
]:rep('runtime/startup-admission.cjs',a,b)
rep('runtime/backend/railway/secure-server.cjs','MAX_CONNECTIONS=260','MAX_CONNECTIONS=1100')
rep('runtime/backend/railway/remote-room-feed.cjs','MAX_OBSERVERS=260','MAX_OBSERVERS=1100')
for a,b in [
 ('input.uids.length!==1000','input.uids.length!==5000'),('new Set(input.uids).size!==1000','new Set(input.uids).size!==5000')
]:rep('catalog/render-catalog.cjs',a,b)
for a,b in [
 ('CHECK(player_limit=1000)','CHECK(player_limit=5000)'),('CHECK(room_limit=250)','CHECK(room_limit=1250)'),
 ('ordinal BETWEEN 1 AND 1000','ordinal BETWEEN 1 AND 5000'),('WHERE NOT retired)>=250','WHERE NOT retired)>=1250'),
 (' 1000,250,clock',' 5000,1250,clock')
]:rep('catalog/catalog-prepare.sql.in',a,b)
