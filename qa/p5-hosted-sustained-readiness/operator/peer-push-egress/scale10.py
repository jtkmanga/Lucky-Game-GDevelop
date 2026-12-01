"""Create a disposable 10K capacity candidate from the tested 5K loopback profile.
Setup only, not authorization or evidence to run a hosted service.
"""
from pathlib import Path
import shutil,sys
src,out=map(Path,sys.argv[1:])
assert src.resolve()!=out.resolve()
shutil.copytree(src,out)
scope=out/'runtime/backend/railway/secure-server.cjs'
assert "LOCAL_PROFILE_NOT_DEPLOYABLE" in scope.read_text()
def rep(f,a,b):
 p=out/f;s=p.read_text()
 assert s.count(a)==1,(f,a,s.count(a))
 p.write_text(s.replace(a,b))
rep('runtime/private-qa-contract.cjs','x.maxConnections!==5000||x.maxRooms!==1250','x.maxConnections!==10000||x.maxRooms!==2500')
for a,b in [
 ('p.roster.length!==5000','p.roster.length!==10000'),('new Set(p.roster).size!==5000','new Set(p.roster).size!==10000'),
 ('r.player_limit!==5000||r.room_limit!==1250','r.player_limit!==10000||r.room_limit!==2500'),
 ('players:5000,rooms:1250','players:10000,rooms:2500')
]:rep('runtime/startup-admission.cjs',a,b)
rep('runtime/backend/railway/secure-server.cjs','MAX_CONNECTIONS=1100','MAX_CONNECTIONS=2150')
rep('runtime/backend/railway/remote-room-feed.cjs','MAX_OBSERVERS=1100','MAX_OBSERVERS=2150')
for a,b in [
 ('input.uids.length!==5000','input.uids.length!==10000'),('new Set(input.uids).size!==5000','new Set(input.uids).size!==10000')
]:rep('catalog/render-catalog.cjs',a,b)
for a,b in [
 ('CHECK(player_limit=5000)','CHECK(player_limit=10000)'),('CHECK(room_limit=1250)','CHECK(room_limit=2500)'),
 ('ordinal BETWEEN 1 AND 5000','ordinal BETWEEN 1 AND 10000'),('WHERE NOT retired)>=1250','WHERE NOT retired)>=2500'),
 (' 5000,1250,clock',' 10000,2500,clock')
]:rep('catalog/catalog-prepare.sql.in',a,b)
