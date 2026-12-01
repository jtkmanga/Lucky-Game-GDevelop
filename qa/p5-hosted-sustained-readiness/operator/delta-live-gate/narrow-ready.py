from pathlib import Path
import sys
rail=Path(sys.argv[1])/'backend/railway'
p=rail/'ready-admission.cjs';s=p.read_text()
assert 'lastDbAt,clockNow})' in s
s=s.replace('lastDbAt,clockNow})','lastDbAt,clockNow,offeredHintMs,proofUntil})')
s=s.replace('now>=lastDbAt&&','Number.isFinite(proofUntil)&&offeredHintMs>0&&now>=proofUntil&&now-proofUntil<=500&&\n  now>=lastDbAt&&')
p.write_text(s)
p=rail/'secure-server.cjs';s=p.read_text()
a="if(rev===revision){\n   epoch=e;"
assert s.count(a)==1
s=s.replace(a,"if(rev===revision){\n   const changedLease=e>epoch;\n   epoch=e;\n   if(changedLease){lastHintMs=0;proofUntil=0;}")
a='actor:currentActor,deadline:currentDeadline,revision,now,lastDbAt,clockNow:Date.now()}'
assert s.count(a)==1
s=s.replace(a,'actor:currentActor,deadline:currentDeadline,revision,now,lastDbAt,clockNow:Date.now(),offeredHintMs:lastHintMs,proofUntil}')
p.write_text(s)
