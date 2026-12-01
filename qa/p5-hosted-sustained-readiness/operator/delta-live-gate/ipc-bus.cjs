'use strict';
const {acceptFromChild,wireBytes}=require(require('node:path').join(process.env.LUCKY_LOCAL_RUNTIME,'backend/railway/private-peer-projection.cjs'));
function createBus({enabled=false,dropEvery=0,blackhole=false,selective=false}={}){
 const endpoints=new Map();
 const interest=selective?require('./selective/room-interest.cjs').createRoomInterest():null;
 const stats={received:0,delta:0,full:0,dropped:0,stalled:0,sent:0,bytes:0,routesAdded:0,routesRemoved:0};
 return {
  sample:()=>({...stats}),
  register(c,owner){
   if(!enabled)return;
   if(interest&&!interest.addListener(c))return;
   const state={pending:0};endpoints.set(c,state);
   c.once('exit',()=>{endpoints.delete(c);interest?.removeListener(c);});
   c.on('message',m=>{
   if(interest&&m?.op==='roomInterest'){
    if(interest.flip(c,m))stats[m.on?'routesAdded':'routesRemoved']++;
    return;
   }
    if(!acceptFromChild(m,owner))return;
    stats.received++;stats[m.op==='peerTurnDelta'?'delta':'full']++;
    if(blackhole||(dropEvery&&stats.received%dropEvery===0)){stats.dropped++;return;}
    const bytes=wireBytes(m);
    const destinations=interest?interest.recipients(m.roomId,c):endpoints.keys();
    for(const target of destinations){
     const s=endpoints.get(target);
     if(!s||target===c||!target.connected)continue;
     if(s.pending>=64){stats.stalled++;continue;}
     s.pending++;
     try{target.send(m,(err)=>{s.pending--;if(err)stats.stalled++;});stats.sent++;stats.bytes+=bytes;}
     catch{s.pending--;stats.stalled++;}
    }
   });
  }
 };
}
module.exports={createBus};
