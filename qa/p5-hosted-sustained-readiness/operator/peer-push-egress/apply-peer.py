from pathlib import Path
import shutil,sys
base=Path(sys.argv[1]); here=Path(__file__).parent
rail=base/'backend/railway'
shutil.copyfile(here/'private-peer-projection.cjs',rail/'private-peer-projection.cjs')
s=rail/'remote-room-feed.cjs'
t=s.read_text()
def edit(a,b):
 global t
 assert t.count(a)==1,a
 t=t.replace(a,b)
edit('r.revision::text,r.lease_epoch::text,',"r.revision::text,r.lease_epoch::text,\n     CASE WHEN $6::boolean THEN r.lease_owner END AS lease_owner,")
edit('SELECT request_slot,recoverable,revision,lease_epoch,','SELECT request_slot,recoverable,revision,lease_epoch,lease_owner,')
edit('entries.map(x=>x.deliveredRevision??null)','entries.map(x=>x.deliveredRevision??null),process.env.LUCKY_LOCAL_PEER_PUSH===\'1\'')
s.write_text(t)
s=rail/'secure-server.cjs';t=s.read_text()
edit("const {MAX_OBSERVERS}=require('./remote-room-feed.cjs');","""const {MAX_OBSERVERS}=require('./remote-room-feed.cjs');
const peerProjection=require('./private-peer-projection.cjs');
const PEER=process.env.LUCKY_LOCAL_PEER_PUSH==='1';""")
edit('const OBSERVE_INTERVAL_MS=250;', 'const OBSERVE_INTERVAL_MS=250;\nconst NON_ACTOR_RECONCILE_MS=1250;')
edit("const batch=[...observers.values()].filter(x=>regular||","const batch=[...observers.values()].filter(x=>(regular&&(!PEER||x.shouldRead(now)))||")
# Empty reconciliation tick must advance cadence to avoid a timer spin.
edit("if(!batch.length)return scheduleObservation();","if(!batch.length){if(regular)nextRegularObserve=now+OBSERVE_INTERVAL_MS;return scheduleObservation();}")
edit("let stopped=false, revision=-1n, epoch=0n, errors=0;","""let stopped=false, revision=-1n, epoch=0n, errors=0;
 let knownOwner=null, seatIndex=null, currentActor=null, lastDbAt=-Infinity, gap=false;
 // A peer without current lease evidence never extends readiness.
 // Reconciliation still validates membership, and a missing/changed owner
 // pauses projection until database evidence establishes the new lease.
 const shouldRead=now=>entry.forming||gap||!knownOwner||seatIndex===currentActor||
   now-lastDbAt>=NON_ACTOR_RECONCILE_MS;""")
edit("epoch=e;\n   // Update", """epoch=e;
   if(PEER&&r.lease_owner){knownOwner=r.lease_owner;seatIndex=r.seat;currentActor=r.current_actor;}
   // Update""")
edit("revision=rev;epoch=e;","""revision=rev;epoch=e;
  if(PEER&&r.lease_owner){knownOwner=r.lease_owner;seatIndex=r.seat;currentActor=r.current_actor;}""")
edit("if(++errors>=4)", "if(PEER){knownOwner=null;gap=true;proofUntil=0;}\n  if(++errors>=4)")
edit("if(!r)return fail();\n  try{","if(!r)return fail();\n  if(PEER){lastDbAt=performance.now();gap=false;}\n  try{")
edit("if(r.recoverable){\n    proofUntil=0;","if(r.recoverable){\n    if(PEER){knownOwner=null;gap=true;}\n    proofUntil=0;")
edit("const entry={ws,uid,roomId,forming:", """const onPeer=m=>{
  if(!current()||entry.forming||gap||errors||!knownOwner)return;
  const verdict=peerProjection.decision(m,{owner:knownOwner,roomId,epoch,revision});
  if(verdict==='repair'){gap=true;proofUntil=0;return;}
  if(verdict!=='apply')return;
  try{
   packet({room_id:roomId,seat:seatIndex,revision:String(m.revision),lease_epoch:m.epoch,
    game_state:m.game,deadline_ms:m.deadline,status:m.game.over?'finished':'playing',
    current_actor:m.game.current,event_type:m.event.type,actor_index:m.event.actor,
    roll:m.event.dice,outcome:m.event.outcome,lease_owner:m.owner},false);
   if(m.game.over)stop();
  }catch{gap=true;proofUntil=0;}
 };
 const entry={ws,uid,roomId,shouldRead,onPeer,forming:""")
edit("else packet(initial,true);","else {packet(initial,true);lastDbAt=performance.now();}")
edit("const observerSlots=createObserverSlotBudget(MAX_OBSERVERS);","""const observerSlots=createObserverSlotBudget(MAX_OBSERVERS);
const observersByRoom=new Map();
if(PEER)process.on('message',m=>{
 if(!peerProjection.stateless(m))return;
 for(const x of observersByRoom.get(m.roomId)??[])x.onPeer(m);
});""")
edit("if(observers.get(uid)===entry)observers.delete(uid);","""if(observers.get(uid)===entry)observers.delete(uid);
  if(PEER){
   const xs=observersByRoom.get(roomId);xs?.delete(entry);
   if(xs?.size===0)observersByRoom.delete(roomId);
  }""")
edit("observers.set(uid,entry);ws.observer=entry;","""observers.set(uid,entry);ws.observer=entry;
 if(PEER){if(!observersByRoom.has(roomId))observersByRoom.set(roomId,new Set());observersByRoom.get(roomId).add(entry);}""")
edit("schedule(room);transmit(room,event);\n  if(next.over)", """schedule(room);transmit(room,event);
  if(PEER&&process.connected)
   peerProjection.publish(m=>process.send(m,()=>{}),room,event,OWNER_ID);
  if(next.over)""")
s.write_text(t)
