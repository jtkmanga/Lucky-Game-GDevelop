'use strict';
const {reconcile}=require('./soak-reconcile.cjs');
const {setTimeout:sleep}=require('node:timers/promises');
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const nat=x=>Number.isSafeInteger(x)&&x>=0;
function newest(rows,prefix,run,now){
 if(!Array.isArray(rows))throw Error('missing provider logs');
 let result=null;
 for(const r of rows){
  if(typeof r?.message!=='string'||!r.message.startsWith(prefix))continue;
  const at=Date.parse(r.timestamp);
  if(!Number.isSafeInteger(at)||at>now+3000||at<=0)throw Error('invalid provider log timestamp');
  const value=JSON.parse(r.message.slice(prefix.length));
  if(value.run!==run)throw Error('unexpected run log');
  if(!result||at>result.at)result={value,at};
 }
 return result;
}
function watcher({run,armedAt,deadline}){
 if(!UUID.test(run??'')||!nat(armedAt)||!nat(deadline)||deadline<=armedAt||deadline-armedAt>4200000)throw Error('invalid soak timer');
 let seenDbSeq=0,lastDbAt=0,lastDbHealthyAt=null,pendingDbError=null;
 let seq=0,progressAt=armedAt,lastReceipts=-1,lastBeat=-1,lastBeatAt=armedAt,overdueStreak=0,reason;
 return input=>{
  if(reason)return reason;
  const {now,runnerLogs,dbLogs}=input;
  if(!nat(now)||now<armedAt)return reason='STOP_BAD_TIME';
  if(now>=deadline)return reason='STOP_HARD_CUTOFF';
  let db,beat,finished,events;
  try{
   db=newest(dbLogs,'SGSOAK_DB_HEALTH ',run,now);
   beat=newest(runnerLogs,'SGSOAK_HEARTBEAT ',run,now);
   finished=newest(runnerLogs,'SGSOAK_RUNNER_RESULT ',run,now);
   events=[];
   for(const item of dbLogs){
    if(typeof item?.message!=='string')continue;
    const prefix=['SGSOAK_DB_HEALTH ','SGSOAK_DB_HEALTH_ERROR '].find(k=>item.message.startsWith(k));
    if(!prefix)continue;
    const one=newest([item],prefix,run,now);
    if(!one||!nat(one.value.seq)||one.value.seq===0)throw Error('invalid database sequence');
    events.push({value:one.value,seq:one.value.seq,at:one.at,error:prefix==='SGSOAK_DB_HEALTH_ERROR '});
   }
   events.sort((a,b)=>a.seq-b.seq||a.at-b.at);
  }catch{return reason='STOP_INVALID_LOGS';}
  // Review each new health event, even a miss superseded by a healthy line.
  for(const ev of events){
   if(ev.seq<=seenDbSeq)continue;
   if(seenDbSeq&&(ev.at<lastDbAt||ev.seq!==seenDbSeq+1))return reason='STOP_DB_READBACK_ERROR';
   seenDbSeq=ev.seq;lastDbAt=ev.at;
   if(ev.error){
    if(pendingDbError!==null||lastDbHealthyAt===null||ev.at-lastDbHealthyAt>12000)return reason='STOP_DB_READBACK_ERROR';
    pendingDbError=ev.at;
   }else{
    if(pendingDbError!==null&&ev.at-pendingDbError>=12000)return reason='STOP_DB_READBACK_ERROR';
    pendingDbError=null;lastDbHealthyAt=ev.at;
    const x=ev.value;
    if(![x.rooms,x.roomsCreated,x.revisionSum,x.receipts,x.playableRooms,x.formingRooms,x.overdueRooms,x.maxOverdueMs].every(nat)||
      x.rooms>25||x.roomsCreated>500||x.rooms>x.roomsCreated||x.overdueRooms>x.playableRooms||
      x.playableRooms+x.formingRooms!==x.rooms||
      (x.overdueRooms?x.maxOverdueMs<=2500:x.maxOverdueMs!==0)||x.revisionSum!==x.receipts||x.receipts<lastReceipts)
     return reason='STOP_BAD_DURABLE_STATE';
    if(x.receipts>=18000)return reason='STOP_RECEIPT_CAP';
    overdueStreak=x.overdueRooms?overdueStreak+1:0;
    if(overdueStreak>=3)return reason='STOP_OVERDUE_ROOM';
    if(x.receipts>lastReceipts){lastReceipts=x.receipts;progressAt=ev.at;}
    seq=ev.seq;
   }
  }
  if(pendingDbError!==null&&now-pendingDbError>=12000)return reason='STOP_DB_READBACK_ERROR';
  if(db){
   if(db.value.seq<seq)return reason='STOP_BAD_DURABLE_STATE';
   if(now-db.at>40000)return reason='STOP_STALE_DB';
  }else if(now-armedAt>40000)return reason='STOP_MISSING_DB';
  if(beat){
   const x=beat.value;
   if(![x.elapsedMs,x.activeRooms,x.sockets,x.reconnects,x.skips].every(nat)||
      x.elapsedMs<lastBeat||x.elapsedMs>=3600000||x.activeRooms>25||x.sockets>100||x.reconnects>25||x.skips>x.reconnects)
    return reason='STOP_BAD_HEARTBEAT';
   if(x.elapsedMs>lastBeat){lastBeat=x.elapsedMs;lastBeatAt=beat.at;}
  }
  // Terminal status stops spend, not a guarantee that acceptance passed.
  if(finished&&finished.at>=armedAt)return reason='STOP_RESULT_OBSERVED';
  if(input.runnerExited)return reason='STOP_RUNNER_EXITED';
  if(now-lastBeatAt>45000)return reason='STOP_NO_HEARTBEAT';
  if(lastBeat>=0&&now-progressAt>45000)return reason='STOP_NO_DURABLE_PROGRESS';
  return 'MONITOR';
 };
}
async function watchAndRemove({journal,run,armedAt,deadline,now=Date.now,io,pollMs=5000,cleanupOptions={}}){
 if(!nat(pollMs)||pollMs<1||pollMs>10000)throw Error('bad poll interval');
 const step=watcher({run,armedAt,deadline});
 const snapshot=structuredClone(journal);
 let decision,failures=0;
 for(;;){
  if(now()>=deadline){decision='STOP_HARD_CUTOFF';break;}
  const signal=AbortSignal.timeout(24000);
  let sample;
  try{sample=await io.readEvidence(snapshot,signal);}
  catch{if(++failures>=3){decision='STOP_PROVIDER_READBACK_UNAVAILABLE';break;}}
  if(sample){
   failures=0;decision=step({...sample,now:now()});
   if(decision!=='MONITOR')break;
  }
  await sleep(pollMs);
 }
 return {decision,decisionAt:new Date(now()).toISOString(),cleanup:await reconcile({journal:snapshot,io,...cleanupOptions})};
}
module.exports={watcher,watchAndRemove};
