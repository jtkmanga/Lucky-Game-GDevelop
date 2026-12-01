from pathlib import Path
import sys
p=Path(sys.argv[1])/'backend/railway/secure-server.cjs'
s=p.read_text()
def edit(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b)
edit("const PEER=process.env.LUCKY_LOCAL_PEER_PUSH==='1';","""const PEER=process.env.LUCKY_LOCAL_PEER_PUSH==='1';
const ROUTE=PEER&&process.env.LUCKY_LOCAL_PEER_ROUTE==='1';
function peerInterest(roomId,on){
 if(!ROUTE||!process.connected)return;
 try{process.send({op:'roomInterest',roomId,on},()=>{});}catch{}
}""")
edit("if(xs?.size===0)observersByRoom.delete(roomId);",
     "if(xs?.size===0){observersByRoom.delete(roomId);peerInterest(roomId,false);}")
edit("if(PEER){if(!observersByRoom.has(roomId))observersByRoom.set(roomId,new Set());observersByRoom.get(roomId).add(entry);}",
"""if(PEER){
  if(!observersByRoom.has(roomId)){observersByRoom.set(roomId,new Set());peerInterest(roomId,true);}
  observersByRoom.get(roomId).add(entry);
 }""")
# If a validated DB reconciliation jumps more than one revision, present
# its authoritative snapshot instead of animating just the last missed roll.
edit("(e>epoch&&rev>revision+1n)?{type:'resume'}:", "(rev>revision+1n)?{type:'resume'}:")
p.write_text(s)
