'use strict';
const {performance}=require('node:perf_hooks');
const caps=Object.freeze({down:88_000_000,up:112_000_000});
function createGuard({expiresAt,onStop,wall=Date.now,mono=()=>performance.now()}){
 const now=wall(),limit=mono()+expiresAt-now;
 if(!Number.isSafeInteger(expiresAt)||expiresAt<=now||expiresAt-now>900000||typeof onStop!=='function')
  throw Error('GUARD_PLAN_REFUSED');
 let cause=null,previous={down:0,up:0};
 const trip=reason=>{if(cause===null){cause=reason;onStop(reason);}return false;};
 function check({down,up}={}){
  if(cause!==null)return false;
  if(wall()>=expiresAt||mono()>=limit)return trip('DEADLINE');
  if(!Number.isSafeInteger(down)||!Number.isSafeInteger(up)||down<previous.down||up<previous.up)
   return trip('TRAFFIC_SAMPLE_INVALID');
  previous={down,up};
  if(down>=caps.down||up>=caps.up)return trip('TRAFFIC_LIMIT');
  return true;
 }
 return {check,trip,get cause(){return cause;}};
}
function attachPgMeter(Pool,Client){
 if(!Client?.prototype?.connect||!Pool?.prototype?.connect)throw Error('PG_METER_UNAVAILABLE');
 // Count the probe and pooled clients using exact connected socket objects.
 // Keep closed sockets for a monotonically increasing total.
 const connect=Client.prototype.connect,streams=new Set();
 Client.prototype.connect=function(...args){
  this.once('connect',()=>{if(this.connection?.stream)streams.add(this.connection.stream);});
  return connect.apply(this,args);
 };
 return ()=>({down:[...streams].reduce((a,b)=>a+(b.bytesRead||0),0),up:[...streams].reduce((a,b)=>a+(b.bytesWritten||0),0)});
}
module.exports={createGuard,attachPgMeter,caps};
