"""Separate owner pulse delivery from the serialized command batch without raising TTL."""
from pathlib import Path
import shutil,sys
b=Path(sys.argv[1])/'backend/railway'
shutil.copyfile(Path(__file__).parent/'pulse-window.cjs',b/'pulse-window.cjs')
p=b/'secure-server.cjs';s=p.read_text()
def edit(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b)
edit("const {shouldCheck}=require('./ready-admission.cjs');","const {shouldCheck}=require('./ready-admission.cjs');\nconst {canPulse}=require('./pulse-window.cjs');")
edit("leaseBatchErrors:0,leaseSingles:0};","leaseBatchErrors:0,leaseSingles:0,separatePulses:0,pulseErrors:0};")
edit("let relayTimer=null,relayBusy=false,relayTicks=0,nextOwnerPulse=0;","""let relayTimer=null,relayBusy=false,relayTicks=0;
let lastRelayProgress=performance.now(),ownerPulseTimer=null;
function scheduleOwnerPulse(){
 if(ownerPulseTimer||shuttingDown||!store.rollMailbox)return;
 ownerPulseTimer=setTimeout(async()=>{
  try{
   const active=[...rooms.values()].some(r=>r.mode==='free'&&!r.game.over&&!r.halted);
   if(canPulse({active,closed:shuttingDown||scopeExpired(),progressAt:lastRelayProgress,now:performance.now()})){
    await store.rollMailbox.pulse(OWNER_ID);counters.separatePulses++;
   }
  }catch(e){counters.pulseErrors++;console.error('Relay pulse deferred',e.code||'RELAY_PULSE_FAILED');}
  finally{ownerPulseTimer=null;scheduleOwnerPulse();}
 },425);
 ownerPulseTimer.unref?.();
}""")
edit("function pollRelay(delayMs=100){\n if(!store.rollMailbox||relayTimer||relayBusy||shuttingDown)return;","""function pollRelay(delayMs=100){
 if(!store.rollMailbox||relayTimer||relayBusy||shuttingDown)return;
 scheduleOwnerPulse();""")
edit("""   await refreshRoomStarts();
   if([...rooms.values()].some(r=>r.mode==='free'&&!r.game.over&&!r.halted)){
    if(performance.now()>=nextOwnerPulse){
     await store.rollMailbox.pulse(OWNER_ID);nextOwnerPulse=performance.now()+500;
    }
    const ready=await store.rollMailbox.ready(OWNER_ID);""",
"""   await refreshRoomStarts();lastRelayProgress=performance.now();
   if([...rooms.values()].some(r=>r.mode==='free'&&!r.game.over&&!r.halted)){
    const ready=await store.rollMailbox.ready(OWNER_ID);
    lastRelayProgress=performance.now();""")
edit("await advance(room,crypto.randomInt(1,7),command.generation);","await advance(room,crypto.randomInt(1,7),command.generation);\n     lastRelayProgress=performance.now();")
p.write_text(s)
