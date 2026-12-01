from pathlib import Path
from sys import argv
base,ordinary=map(Path,argv[1:])
def run(path,pairs):
 s=path.read_text()
 for a,b in pairs:
  assert s.count(a)==1,(str(path),a,s.count(a))
  s=s.replace(a,b)
 path.write_text(s)
backend=base/'runtime/backend/railway'
run(base/'catalog/catalog-prepare.sql.in',[('CREATE SCHEMA lg_p5p_scope AUTHORIZATION',"""CREATE TABLE lg_p5p_relay.owner_pulse (
 owner_id uuid PRIMARY KEY, expires_at timestamptz NOT NULL
);
ALTER TABLE lg_p5p_relay.owner_pulse ENABLE ROW LEVEL SECURITY;
GRANT SELECT,INSERT,UPDATE ON lg_p5p_relay.owner_pulse TO @WRITER@;
CREATE POLICY scoped_owner_pulse ON lg_p5p_relay.owner_pulse TO @WRITER@ USING(true) WITH CHECK(true);

CREATE SCHEMA lg_p5p_scope AUTHORIZATION""")])
run(base/'catalog/catalog-drop.sql.in',[('DROP TABLE lg_p5p_relay.commands,lg_p5p_relay.connections RESTRICT;',
'DROP TABLE lg_p5p_relay.commands,lg_p5p_relay.connections,lg_p5p_relay.owner_pulse RESTRICT;')])
# Scope-aware DB clock. Owner pulses are observational; they cannot create or renew room leases.
run(backend/'roll-mailbox.cjs',[('  async bind(roomId,uid,generation,{queued=false}={}){',"""  async pulse(ownerId){
   await pool.query(`INSERT INTO lg_p5p_relay.owner_pulse(owner_id,expires_at)
      VALUES($1,clock_timestamp()+interval '1.5 seconds')
      ON CONFLICT(owner_id) DO UPDATE SET expires_at=excluded.expires_at`,[ownerId]);
  },
  async bind(roomId,uid,generation,{queued=false}={}){"""),
 ('AND r.deadline_ms>extract(epoch FROM clock_timestamp())*1000\n      AND r.seats','''AND r.deadline_ms>extract(epoch FROM clock_timestamp())*1000
      AND EXISTS(SELECT 1 FROM lg_p5p_relay.owner_pulse h
       WHERE h.owner_id=r.lease_owner AND h.expires_at>clock_timestamp())
      AND r.seats'''),
 ('ready_generation,ready_until FROM lg_p5p_relay.connections LIMIT 0','ready_generation,ready_until FROM lg_p5p_relay.connections LIMIT 0'),
 ('  async refreshStartSeats(seats){','  async refreshStartSeats(seats){')])
run(backend/'remote-room-feed.cjs',[('     r.deadline_ms,r.status,','''     r.deadline_ms,r.status,(r.game_state->>'current')::int AS current_actor,
     floor(extract(epoch FROM statement_timestamp())*1000)::bigint::text AS sample_ms,
     floor(extract(epoch FROM (h.expires_at-interval '1.5 seconds'))*1000)::bigint::text AS pulse_ms,
     coalesce(greatest(0,least(1500,floor(extract(epoch FROM (least(h.expires_at,r.lease_until)-statement_timestamp()))*1000))),0)::int AS pulse_left,'''),
 ('    CROSS JOIN LATERAL jsonb_array_elements','    LEFT JOIN lg_p5p_relay.owner_pulse h ON h.owner_id=r.lease_owner\n    CROSS JOIN LATERAL jsonb_array_elements')])
# PG least ignores NULL, so explicitly require a non-NULL pulse below.
run(backend/'secure-server.cjs',[
 (' let stopped=false, revision=-1n, epoch=0n, errors=0;',""" let stopped=false, revision=-1n, epoch=0n, errors=0;
 let pulseGate=Number(initial.sample_ms),lastHintAt=-Infinity,lastHintMs=0,proofUntil=0;
 function hint(row){
  if(typeof row.pulse_ms!=='string'||row.status!=='playing'||row.seat!==row.current_actor||
     !(Number(row.pulse_ms)>pulseGate)||!Number.isSafeInteger(row.pulse_left))return 0;
  return Math.max(0,Math.min(1500,row.pulse_left));
 }
 function updateHint(ms){
  proofUntil=performance.now()+ms;
  lastHintAt=performance.now();lastHintMs=ms;
 }"""),
 ('  if(rev===revision){epoch=e;return;} // refresh the relay fence, not the UI',"""  const ms=hint(r);
  if(rev===revision){
   epoch=e;
   // Update the actor's proof without replaying old turn animations; spectators
   // get no periodic messages. A negative hint immediately revokes readiness.
   if((ms>0)!==(lastHintMs>0)||(ms>0&&performance.now()-lastHintAt>=500)){
    if(ws.bufferedAmount>=262144)throw Error('observer backpressure');
    send(ws,{type:'roll_ready',roomId,revision:Number(rev),rollReadyMs:ms});updateHint(ms);
   }
   return;
  }"""),
 ('  send(ws,{type:\'state\',roomId,revision:Number(rev),seat:r.seat,game,deadline:r.deadline_ms===null?null:Number(r.deadline_ms),event});',
  "  send(ws,{type:'state',roomId,revision:Number(rev),seat:r.seat,game,deadline:r.deadline_ms===null?null:Number(r.deadline_ms),event,rollReadyMs:ms});updateHint(ms);"),
 ("   if(r.recoverable){recoverForObserver(entry);return;}","""   if(r.recoverable){
    proofUntil=0;
    if(lastHintMs>0){send(ws,{type:'roll_ready',roomId,revision:Number(revision),rollReadyMs:0});updateHint(0);}
    recoverForObserver(entry);return;
   }"""),
 ("  roll:()=>requestRelayRoll(ws,String(epoch),String(revision))};","""  roll:()=>{
   if(performance.now()>=proofUntil)return send(ws,{type:'error',message:'ห้องกำลังกู้คืน กรุณารอสักครู่'});
   return requestRelayRoll(ws,String(epoch),String(revision));
  }};"""),
 ('let relayTimer=null,relayBusy=false,relayTicks=0;','let relayTimer=null,relayBusy=false,relayTicks=0,nextOwnerPulse=0;'),
 ('   if([...rooms.values()].some(r=>r.mode===\'free\'&&!r.game.over&&!r.halted)){',"""   if([...rooms.values()].some(r=>r.mode==='free'&&!r.game.over&&!r.halted)){
    if(performance.now()>=nextOwnerPulse){
     await store.rollMailbox.pulse(OWNER_ID);nextOwnerPulse=performance.now()+500;
    }""")])
for rail in [backend,ordinary/'backend/railway']:
 run(rail/'turn-clock-wire.cjs',[
  ("  if(obj.type!=='state')return obj;","""  if(obj.type==='roll_ready'){
   const s=sent.get(ws);
   if(s?.roomId===obj.roomId&&s.revision===obj.revision){
    s.readyUntil=monotonic()+obj.rollReadyMs;
   }
   return obj;
  }
  if(obj.type!=='state')return obj;"""),
  ("return {...obj,turnRemainingMs:null};","return {...obj,turnRemainingMs:null,rollReadyMs:0};"),
  ("  sent.set(ws,{roomId:obj.roomId,revision:obj.revision,deadline:obj.deadline});\n  return {...obj,turnRemainingMs:remaining(obj.deadline)};","""  const rollReadyMs=obj.rollReadyMs??20000;
  sent.set(ws,{roomId:obj.roomId,revision:obj.revision,deadline:obj.deadline,readyUntil:monotonic()+rollReadyMs});
  return {...obj,turnRemainingMs:remaining(obj.deadline),rollReadyMs};"""),
  ("roomId:last.roomId,revision:last.revision,turnRemainingMs:remaining(last.deadline)}));","""roomId:last.roomId,revision:last.revision,turnRemainingMs:remaining(last.deadline),
    rollReadyMs:Math.max(0,Math.floor(last.readyUntil-monotonic()))}));""")])
run(ordinary/'tools/prepare_railway_secure.py',[
 ('let luckyClockRetry=null;',"""let luckyClockRetry=null,luckyRollReadyUntil=null;
function luckyRollProof(ms,age=0){
 luckyRollReadyUntil=Number.isFinite(ms)&&ms>age&&ms<=20000?performance.now()+ms-age:null;
}"""),
 ('luckyClockEnd=null;luckyClockRevision=null;','luckyClockEnd=null;luckyClockRevision=null;luckyRollProof(0);'),
 ('!movementRunning&&!document.hidden&&luckyClockLeft()>0;','!movementRunning&&!document.hidden&&luckyClockLeft()>0&&luckyRollReadyUntil!==null&&performance.now()<luckyRollReadyUntil;'),
 (' luckyClearClockRequest();luckyClockEnd=null;onlineClock();',' luckyClearClockRequest();luckyClockEnd=null;luckyRollProof(0);onlineClock();'),
 ('if(document.hidden){luckyClearClockRequest();luckyClockEnd=null;onlineClock();}','if(document.hidden){luckyClearClockRequest();luckyClockEnd=null;luckyRollProof(0);onlineClock();}'),
 ('  luckyApplyClockSample(!document.hidden&&!msg.game?.over?msg.turnRemainingMs:null);','''  luckyApplyClockSample(!document.hidden&&!msg.game?.over?msg.turnRemainingMs:null);
  luckyRollProof(!document.hidden&&!msg.game?.over?msg.rollReadyMs:0);'''),
 ("   if(message.type==='turn_clock'){","""   if(message.type==='roll_ready'){
    if(!document.hidden&&onlineActive&&!localGame?.over&&message.roomId===onlineRoomId&&
       message.revision===luckyClockRevision){luckyRollProof(message.rollReadyMs);onlineClock();}
    return;
   }
   if(message.type==='turn_clock'){"""),
 ('luckyApplyClockSample(message.turnRemainingMs,rtt/2);onlineClock();','luckyApplyClockSample(message.turnRemainingMs,rtt/2);luckyRollProof(message.rollReadyMs,rtt/2);onlineClock();')])
