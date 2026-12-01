from pathlib import Path
import shutil,sys
root=Path(sys.argv[1]);rail=root/'backend/railway';here=Path(__file__).parent
shutil.copyfile(here/'delta/turn-wire.cjs',rail/'peer-turn-wire.cjs')
shutil.copyfile(here/'ready-admission.cjs',rail/'ready-admission.cjs')
p=rail/'private-peer-projection.cjs';s=p.read_text()
def edit(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b)
edit('const MAX_BYTES=4096;',"""const {encode,decode}=require('./peer-turn-wire.cjs');
const MAX_BYTES=4096;""")
edit("function stateless(frame){\n return frame?.op==='peerTurn'", """function stateless(frame){
 const state=frame?.op==='peerTurnDelta'?frame?.wire?.fields:frame?.game;
 if(frame?.op==='peerTurnDelta'&&(!Number.isSafeInteger(frame.wire?.base)||frame.wire.base<0||
  !Array.isArray(frame.wire.append)||frame.wire.append.length>8||!frame.wire.append.every(s=>typeof s==='string')))return false;
 return (frame?.op==='peerTurn'||frame?.op==='peerTurnDelta')""")
edit('!!frame.game&&typeof frame.game.over===\'boolean\'&&Number.isInteger(frame.game.current)&&frame.game.current>=0&&frame.game.current<=3&&\n  (frame.game.over?',"""!!state&&typeof state.over==='boolean'&&Number.isInteger(state.current)&&state.current>=0&&state.current<=3&&
  (state.over?""")
edit('function publish(send,room,event,owner){','function publish(send,room,event,owner,previous=null){')
edit("const m={op:'peerTurn'", "const m={op:'peerTurn'")
edit('if(!stateless(m)||wireBytes(m)>MAX_BYTES)return false;',"""if(previous){
  const wire=encode(previous,room.game);
  if(wire){delete m.game;m.wire=wire;m.op='peerTurnDelta';}
 }
 if(!stateless(m)||wireBytes(m)>MAX_BYTES)return false;""")
edit('module.exports={MAX_BYTES,stateless,decision,wireBytes,publish,acceptFromChild};',"""function reconstruct(frame,previous){
 if(!stateless(frame))return null;
 return frame.op==='peerTurnDelta'?decode(previous,frame.wire):frame.game;
}
module.exports={MAX_BYTES,stateless,decision,wireBytes,publish,acceptFromChild,reconstruct};""")
p.write_text(s)
p=rail/'secure-server.cjs';s=p.read_text()
edit("const peerProjection=require('./private-peer-projection.cjs');","""const peerProjection=require('./private-peer-projection.cjs');
const {shouldCheck}=require('./ready-admission.cjs');
const counters=globalThis.luckyDeltaMetrics={emittedDelta:0,emittedFull:0,droppedOnPublish:0,receivedDelta:0,receivedFull:0,gap:0,decodeFailed:0,expiredHint:0,checked:0,accepted:0,denied:0,blocked:0};""")
edit("let knownOwner=null, seatIndex=null, currentActor=null, lastDbAt=-Infinity, gap=false;", """let knownOwner=null, seatIndex=null, currentActor=null, lastDbAt=-Infinity, gap=false;
 let baseline=null, currentDeadline=null;""")
edit('revision=rev;epoch=e;',"""baseline=r.game_state;currentDeadline=r.deadline_ms===null?null:Number(r.deadline_ms);
  revision=rev;epoch=e;""")
edit("if(verdict==='repair'){gap=true;proofUntil=0;return;}", "if(verdict==='repair'){counters.gap++;gap=true;proofUntil=0;return;}")
edit("if(verdict!=='apply')return;\n  try{", """if(verdict!=='apply')return;
  try{
   const game=peerProjection.reconstruct(m,baseline);
   if(!game){counters.decodeFailed++;gap=true;proofUntil=0;return;}
   counters[m.op==='peerTurnDelta'?'receivedDelta':'receivedFull']++;""")
edit("game_state:m.game,deadline_ms:m.deadline,status:m.game.over?'finished':'playing',\n    current_actor:m.game.current", "game_state:game,deadline_ms:m.deadline,status:game.over?'finished':'playing',\n    current_actor:game.current")
edit('if(m.game.over)stop();','if(game.over)stop();')
edit("""roll:()=>{
   if(performance.now()>=proofUntil)return send(ws,{type:'error',message:'ห้องกำลังกู้คืน กรุณารอสักครู่'});
   return requestRelayRoll(ws,String(epoch),String(revision));
  }""","""roll:async()=>{
   const now=performance.now();
   if(now<proofUntil)return requestRelayRoll(ws,String(epoch),String(revision));
   counters.expiredHint++;
   if(!PEER||!shouldCheck({current:current(),forming:entry.forming,gap,errors,knownOwner,seat:seatIndex,
    actor:currentActor,deadline:currentDeadline,revision,now,lastDbAt,clockNow:Date.now()})){
    counters.blocked++;
    return send(ws,{type:'error',message:'ห้องกำลังกู้คืน กรุณารอสักครู่'});
   }
   counters.checked++;
   if(await requestRelayRoll(ws,String(epoch),String(revision)))counters.accepted++;else counters.denied++;
  }""")
edit("""if(!b||!await store.rollMailbox.offer(b.roomId,b.uid,b.generation,epoch,revision))
  send(ws,{type:'error',message:'ยังไม่ถึงตาหรือห้องกำลังอัปเดต'});""","""if(!b||!await store.rollMailbox.offer(b.roomId,b.uid,b.generation,epoch,revision)){
  send(ws,{type:'error',message:'ยังไม่ถึงตาหรือห้องกำลังอัปเดต'});return false;
 }
 return true;""")
edit("""if(PEER&&process.connected)
   peerProjection.publish(m=>process.send(m,()=>{}),room,event,OWNER_ID);""","""if(PEER&&process.connected){
   let queued=false;
   peerProjection.publish(m=>{
    const result=process.send(m,()=>{});
    queued=true;counters[m.op==='peerTurnDelta'?'emittedDelta':'emittedFull']++;return result;
   },room,event,OWNER_ID,old);
   if(!queued)counters.droppedOnPublish++;
  }""")
p.write_text(s)
