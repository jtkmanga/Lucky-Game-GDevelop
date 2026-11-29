'use strict';
const {performance}=require('node:perf_hooks');
const {LIMITS,decide}=require('./soak-stop.cjs');

function withTimeout(p,ms){
 let timer;
 return Promise.race([p,new Promise((_,bad)=>{timer=setTimeout(()=>bad(Error('deadline')),ms);})])
  .finally(()=>clearTimeout(timer));
}
function observeChild(child){
 if(!child||!Number.isInteger(child.pid)||!child.once||!child.kill)throw Error('owned child required');
 return new Promise((resolve,reject)=>{
  if(child.exitCode!==null||child.signalCode!==null)return resolve({code:child.exitCode,signal:child.signalCode});
  child.once('exit',(code,signal)=>resolve({code,signal}));
  child.once('error',reject);
 });
}
async function supervise({child,durable,telemetry,now=()=>performance.now(),config={}}){
 const {activeMs=LIMITS.activeMs,pollMs=2000,queryMs=1200,quietMs=45000,graceMs=3000,requireRoomHealth=false}=config;
 const ns=[activeMs,pollMs,queryMs,quietMs,graceMs];
 if(!ns.every(x=>Number.isSafeInteger(x)&&x>0)||activeMs>LIMITS.activeMs||
  pollMs>5000||queryMs>3000||quietMs>45000||graceMs>5000||
  typeof requireRoomHealth!=='boolean'||typeof durable!=='function'||typeof telemetry!=='function')throw Error('invalid supervisor configuration');
 const created=now(),end=observeChild(child);let ended=false,lastProgress=created,old=null,lastReconnects=0,roomDrift=0,overdueStreak=0,checks=0,ticks=0,timer;
 end.then(()=>{ended=true;},()=>{ended=true;});
 const cutoff=new Promise(resolve=>{timer=setTimeout(()=>resolve('STOP_TIME_COMPLETE'),activeMs);});
 let current=true;
 const loop=async()=>{
  while(current){
   if(ended)return 'STOP_CHILD_EXITED';
   const sent=now();
   let db,wire;
   try{[db,wire]=await withTimeout(Promise.all([Promise.resolve().then(durable),Promise.resolve().then(telemetry)]),queryMs);}
   catch{return 'STOP_SAMPLE_UNAVAILABLE';}
   if(!current)return 'STOP_TIME_COMPLETE';
   const seenAt=now(),ageMs=Math.ceil(seenAt-wire?.capturedAt);
   const elapsedMs=Math.floor(seenAt-created);
   if(!db||!wire||!Number.isFinite(sent)||!Number.isFinite(seenAt)||
      seenAt<sent||elapsedMs<0||!Number.isSafeInteger(wire.rooms)||wire.rooms<0||wire.rooms>LIMITS.maxRooms||wire.capturedAt<created||wire.capturedAt>seenAt||
      !Number.isSafeInteger(db.revisionSum)||db.revisionSum<0)return 'STOP_INVALID_MEASUREMENT';
   const verdict=decide({elapsedMs,ageMs,listeners:wire.listeners,rooms:db.rooms,
    roomsCreated:db.roomsCreated,receipts:db.receipts,reconnects:wire.reconnects,
    badStates:wire.badStates,paused:wire.paused});
   if(requireRoomHealth){
    const counts=[db.playableRooms,db.formingRooms,db.overdueRooms,db.maxOverdueMs];
    if(!counts.every(x=>Number.isSafeInteger(x)&&x>=0)||db.playableRooms+db.formingRooms!==db.rooms||
       db.overdueRooms>db.playableRooms||(db.overdueRooms?db.maxOverdueMs<=2500:db.maxOverdueMs!==0))
     return 'STOP_INVALID_ROOM_HEALTH';
    overdueStreak=db.overdueRooms?overdueStreak+1:0;
    if(overdueStreak>=3)return 'STOP_OVERDUE_ROOM';
   }
   if(verdict!=='CONTINUE')return verdict;
   roomDrift=db.rooms===wire.rooms?0:roomDrift+1;
   if(db.revisionSum!==db.receipts||roomDrift>=3)return 'STOP_DIVERGENCE';
   if(db.roomsCreated<(old?.roomsCreated??0)||db.receipts<(old?.receipts??0)||wire.reconnects<lastReconnects)
    return 'STOP_COUNTER_REGRESSION';
   if(db.receipts>(old?.receipts??0))lastProgress=seenAt;
   old=db;lastReconnects=wire.reconnects;checks++;
   if(seenAt-lastProgress>=quietMs)return 'STOP_NO_DURABLE_PROGRESS';
   const pause=new Promise(resolve=>{releasePause=resolve;wake=setTimeout(resolve,pollMs);});ticks++;
   await pause;
  }
 };
 let wake,releasePause,reason;
 // Stop on wall-elapsed cutoff even while a measurement is outstanding.
 try{reason=await Promise.race([loop(),cutoff,end.then(()=> 'STOP_CHILD_EXITED',()=> 'STOP_CHILD_EXITED')]);}
 catch{reason='STOP_SUPERVISOR_ERROR';}
 finally{current=false;clearTimeout(timer);clearTimeout(wake);releasePause?.();}
 let escalated=false;
 if(!ended){
  child.kill('SIGTERM');
  try{await withTimeout(end,graceMs);}
  catch{escalated=true;child.kill('SIGKILL');}
 }
 const exit=await withTimeout(end,graceMs);
 return {reason,checks,ticks,lastReceipts:old?.receipts??null,escalated,exit,childStopped:true};
}
module.exports={supervise};
