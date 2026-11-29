'use strict';
const {boundProbe}=require('./soak-readback.cjs');
function heartbeat({pool,run,intake,emit=console.log,intervalMs=5000}){
 const probe=boundProbe(pool,run,{roomHealth:true});
 let seq=0,closed=false,busy=false;
 async function sample(){
  if(closed||busy||Date.now()>=intake)return;
  busy=true;
  try{
   const row=await probe();
   if(!closed)emit('SGSOAK_DB_HEALTH '+JSON.stringify({run,seq:++seq,...row}));
  }catch{
   // No credential/error strings in provider logs. An outside watcher
   // treats missing or failed readback as a reason to stop the scoped run.
   if(!closed)emit('SGSOAK_DB_HEALTH_ERROR '+JSON.stringify({run,seq:++seq}));
  }finally{busy=false;}
 }
 const timer=setInterval(()=>{void sample();},intervalMs);timer.unref();
 return {sample,close(){closed=true;clearInterval(timer);}};
}
module.exports={heartbeat};
