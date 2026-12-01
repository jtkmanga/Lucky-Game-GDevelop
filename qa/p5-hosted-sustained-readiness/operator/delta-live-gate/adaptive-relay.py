"""Avoid the fixed 100 ms idle wait after a saturated relay poll (local only)."""
from pathlib import Path
import sys
p=Path(sys.argv[1])/'backend/railway/secure-server.cjs';s=p.read_text()
def edit(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b)
edit('accepted:0,denied:0,blocked:0','accepted:0,denied:0,blocked:0,relayPolls:0,relaySaturated:0,relayCommands:0,relayCommitAttempts:0')
edit('function pollRelay(){','function pollRelay(delayMs=100){')
edit('relayTimer=null;relayBusy=true;','relayTimer=null;relayBusy=true;\n  let nextDelay=100;')
edit('const ready=await store.rollMailbox.ready(OWNER_ID);','''const ready=await store.rollMailbox.ready(OWNER_ID);
    counters.relayPolls++;counters.relayCommands+=ready.length;
    if(ready.length>=12){nextDelay=10;counters.relaySaturated++;}''')
edit("await advance(room,crypto.randomInt(1,7),command.generation);","counters.relayCommitAttempts++;await advance(room,crypto.randomInt(1,7),command.generation);")
edit("finally{relayBusy=false;pollRelay();}\n },100);","finally{relayBusy=false;pollRelay(nextDelay);}\n },delayMs);")
p.write_text(s)
