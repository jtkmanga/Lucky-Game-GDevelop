'use strict';
// Count outcomes in the window where each attempt was scheduled. Samples
// of population are independent of successful latency observations.
const WINDOW=300000,DURATION=3600000;
function coverage(){
 const windows=Array.from({length:12},()=>({scheduled:0,completed:0,failed:0,samples:0,plannedReconnectSamples:0,
  minOpenSockets:null,minActiveRooms:null,minUnplannedOpenSockets:null}));
 let scheduled=0;
 function window(atMs){
  if(!Number.isFinite(atMs)||atMs<0||atMs>=DURATION)throw Error('outside soak window');
  return windows[Math.floor(atMs/WINDOW)];
 }
 return {
  scheduleRoll(atMs){
   const w=window(atMs);
   if(scheduled>=18000)throw Error('soak roll cap');
   scheduled++;w.scheduled++;
   let settled=false;
   return (outcome,settledAtMs)=>{
    if(settled||!['completed','failed'].includes(outcome)||!Number.isFinite(settledAtMs)||settledAtMs<atMs)
     throw Error('invalid roll settlement');
    settled=true;w[outcome]++;
   };
  },
  observe({atMs,openSockets,activeRooms,plannedReconnects=0}){
   const w=window(atMs);
   const nat=(n,max)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
   if(!nat(openSockets,100)||!nat(activeRooms,25)||!nat(plannedReconnects,100-openSockets))throw Error('invalid population sample');
   w.samples++;
   if(plannedReconnects>0)w.plannedReconnectSamples++;
   const min=(a,b)=>a===null?b:Math.min(a,b);
   w.minOpenSockets=min(w.minOpenSockets,openSockets);
   w.minActiveRooms=min(w.minActiveRooms,activeRooms);
   w.minUnplannedOpenSockets=min(w.minUnplannedOpenSockets,openSockets+plannedReconnects);
  },
  snapshot(){return windows.map((w,i)=>({index:i,...w,inFlight:w.scheduled-w.completed-w.failed}));}
 };
}
module.exports={coverage};
