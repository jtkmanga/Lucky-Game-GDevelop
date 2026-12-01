"""Bounded loopback measurement on the existing trace-profile; no authority changes."""
from pathlib import Path
import shutil,sys
b=Path(sys.argv[1])/'backend/railway';here=Path(__file__).parent
shutil.copyfile(here/'trace-meter.cjs',b/'trace-meter.cjs')
p=b/'secure-server.cjs';s=p.read_text()
def edit(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b)
edit("const peerProjection=require('./private-peer-projection.cjs');","""const peerProjection=require('./private-peer-projection.cjs');
const {now:traceNow,sampled:traceSample}=require('./trace-meter.cjs');
function trace(room,rev,stage,seat,t){
 if(!traceSample(room,rev)||!process.connected)return;
 process.send({op:'qaTurnTrace',room,rev,stage,seat,t:t??traceNow()},()=>{});
}""")
edit("if(ws?.readyState!==WebSocket.OPEN||ws.bufferedAmount>=262144)return;","""if(ws?.readyState!==WebSocket.OPEN||ws.bufferedAmount>=262144)return;
 if(obj.type==='state'&&obj.event?.type==='roll')trace(obj.roomId,obj.revision,'ws',obj.seat);""")
edit("const b=ws.rollBinding;\n if(!b||!await store.rollMailbox.offer(b.roomId,b.uid,b.generation,epoch,revision)){","""const b=ws.rollBinding,reported=Number(revision)+1;
 if(b)trace(b.roomId,reported,'offerStart');
 const offered=b&&await store.rollMailbox.offer(b.roomId,b.uid,b.generation,epoch,revision);
 if(b)trace(b.roomId,reported,'offerDone');
 if(!offered){""")
edit("counters.relayCommitAttempts++;await advance(room,crypto.randomInt(1,7),command.generation);","""counters.relayCommitAttempts++;
     const rev=room.revision+1;
     trace(room.id,rev,'queued',undefined,+command.queued_at);trace(room.id,rev,'ownerStart');
     await advance(room,crypto.randomInt(1,7),command.generation);""")
edit("  requireRuleTransition(old,next,receipt,awards);\n  const {revision,", """  requireRuleTransition(old,next,receipt,awards);
  if(relay!==null)trace(room.id,expectedRevision+1,'pgStart');
  const {revision,""")
edit("  // A concurrent heartbeat failure may halt","  if(relay!==null)trace(room.id,revision,'pgDone');\n  // A concurrent heartbeat failure may halt")
edit("   peerProjection.publish(m=>{\n    const result=process.send","   peerProjection.publish(m=>{\n    if(relay!==null)trace(room.id,revision,'pub');\n    const result=process.send")
# Receiver input timestamp overlaps decode and enqueue; keep seat dimension.
edit("  if(verdict!=='apply')return;\n  try{","  if(verdict!=='apply')return;\n  if(m.event.type==='roll')trace(roomId,m.revision,'peer',seatIndex);\n  try{")
p.write_text(s)
