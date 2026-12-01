"""Keep strict unexpected-socket-close failure and retain bounded synthetic metadata."""
from pathlib import Path
import sys
p=Path(sys.argv[1]);s=p.read_text()
a='const diagnostics={},offerReadbacks=[],probeTimeouts=[],stageErrors=[],wsActionErrors=[],holdSamples=[];'
assert s.count(a)==1
s=s.replace(a,a+'\nconst closeEvidence=[],childExits=[];')
a=" socket.on('close',()=>{if(!closing)errors.push('unexpected socket close');});"
assert s.count(a)==1
s=s.replace(a,""" socket.on('close',(code,raw)=>{
  if(closing)return;
  const reason=raw.toString();
  const safe=['room feed unavailable','queue session replaced or expired','duplicate session','QA window closed','Server capacity gate'].includes(reason)?reason:reason?'other':'none';
  if(closeEvidence.length<20)closeEvidence.push({side,code,reason:safe,hadRoom:!!p.head,open:openSockets()});
  errors.push('unexpected socket close');
 });""")
a="const done=once(c,'exit');children.push({c,done,side});"
assert s.count(a)==1
s=s.replace(a,a+"\n  c.on('exit',(code,signal)=>{if(!closing&&childExits.length<8)childExits.push({side,code,signal});});")
a="event:'failure',pgHolds,holdSamples,"
assert s.count(a)==1
s=s.replace(a,"event:'failure',closeEvidence,childExits,pgHolds,holdSamples,")
p.write_text(s)
