"""After a successful fenced SQL offer, wake the correct local trusted owner.
No wake confers authority. The existing SQL ready/lease/commit gates and
fallback polling continue to apply. Local fixture only.
"""
from pathlib import Path
import sys
b=Path(sys.argv[1])/'backend/railway'
p=b/'roll-mailbox.cjs';s=p.read_text()
a='ON CONFLICT DO NOTHING`,[roomId,uid,generation,leaseEpoch,revision]);\n   return q.rowCount===1;'
assert s.count(a)==1
p.write_text(s.replace(a,'ON CONFLICT DO NOTHING RETURNING owner_id`,[roomId,uid,generation,leaseEpoch,revision]);\n   return q.rows[0]?.owner_id??null;'))
p=b/'secure-server.cjs';s=p.read_text()
def edit(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b)
edit(" if(b)trace(b.roomId,reported,'offerDone');\n if(!offered){",""" if(b)trace(b.roomId,reported,'offerDone');
 if(offered===OWNER_ID)kickRelay();
 else if(offered&&process.connected)process.send({op:'qaRelayWake',owner:offered},()=>{});
 if(!offered){""")
edit('let relayTimer=null,relayBusy=false,relayTicks=0,nextOwnerPulse=0;','''let relayTimer=null,relayBusy=false,relayTicks=0,nextOwnerPulse=0;
let quickRelay=false,wakePending=false,nextStartRefresh=0,nextRelayPrune=0;
function kickRelay(){
 if(shuttingDown)return;
 if(relayBusy){wakePending=true;return;}
 if(relayTimer&&quickRelay)return;
 if(relayTimer){clearTimeout(relayTimer);relayTimer=null;}
 pollRelay(12);
}
if(PEER)process.on('message',m=>{if(m?.op==='qaRelayWake'&&m.owner===OWNER_ID)kickRelay();});''')
edit(" if(!store.rollMailbox||relayTimer||relayBusy||shuttingDown)return;\n relayTimer=setTimeout"," if(!store.rollMailbox||relayTimer||relayBusy||shuttingDown)return;\n quickRelay=delayMs<=12;\n relayTimer=setTimeout")
edit("  finally{relayBusy=false;pollRelay(nextDelay);}","  finally{relayBusy=false;const wake=wakePending;wakePending=false;pollRelay(wake?12:nextDelay);}")
edit('   await refreshRoomStarts();','   if(performance.now()>=nextStartRefresh){await refreshRoomStarts();nextStartRefresh=performance.now()+100;}')
edit('   if(++relayTicks>=25){relayTicks=0;await store.rollMailbox.prune();}','   if(performance.now()>=nextRelayPrune){await store.rollMailbox.prune();nextRelayPrune=performance.now()+2500;}')
p.write_text(s)
