// For the isolated signed WSS lab. Only a matching response from the currently
// bound socket refreshes the session. One outstanding nonce per socket.
import {randomBytes} from 'node:crypto';

export function staggered({groups=30, stepMs=1000, refresh, onError}){
 if(!Number.isInteger(groups)||groups<1||groups>60||!Number.isFinite(stepMs)||stepMs<1)
  throw Error('HEARTBEAT_SETTINGS');
 const buckets=Array.from({length:groups},()=>new Set());
 let next=0,index=0;
 const counters={pings:0,pongs:0,refreshes:0,ignored:0,errors:0};
 const timer=setInterval(()=>{
  for(const p of buckets[index]){
   if(p.ws.readyState!==1)continue;
   if(p.pending && performance.now()<p.expiresAt)continue;
   p.pending=randomBytes(8);
   p.expiresAt=performance.now()+2*groups*stepMs;
   p.ws.ping(p.pending);
   counters.pings++;
  }
  index=(index+1)%groups;
 },stepMs);
 timer.unref();
 return {bind(ws,claim){
   const bucket=buckets[next++%groups],p={ws,pending:null,closed:false};
   bucket.add(p);
   ws.on('pong',async b=>{
    if(p.closed||!p.pending||performance.now()>=p.expiresAt||!p.pending.equals(b)){counters.ignored++;return;}
    p.pending=null;counters.pongs++;
    try{await refresh(claim);counters.refreshes++;}
    catch(e){if(!p.closed){counters.errors++;onError?.(e);}}
   });
   ws.once('close',()=>{p.closed=true;p.pending=null;bucket.delete(p);});
  },
  counts:()=>({...counters}), stop:()=>clearInterval(timer)};
}
