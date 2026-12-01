'use strict';
const {performance}=require('node:perf_hooks');
const now=()=>performance.timeOrigin+performance.now();
function sampled(id,revision){
 return typeof id==='string'&&Number.isSafeInteger(revision)&&revision>0&&((parseInt(id.slice(0,2),16)+revision)&15)===0;
}
function makeMeter({limit=12000}={}){
 const rooms=new Map();let dropped=0;
 function mark(room,rev,stage,t=now(),seat){
  if(!sampled(room,rev)||!Number.isFinite(t))return;
  const k=room+':'+rev;
  let row=rooms.get(k);
  if(!row){if(rooms.size>=limit){dropped++;return;}row={};rooms.set(k,row);}
  const field=seat===undefined?stage:stage+seat;
  row[field]??=t;
 }
 function stats(from,to){
  const channels={offer:[],queuedToOwner:[],rules:[],pgCommit:[],commitToPublish:[],peerIpc:[],peerToWs:[],wsToClient:[],complete:[]};
  const push=(k,b,a)=>{if(Number.isFinite(a)&&Number.isFinite(b)&&b>=a)channels[k].push(b-a);};
  let selected=0;
  for(const r of rooms.values()){
   if(!(r.sent>=from&&r.sent<to))continue;
   selected++;
   push('offer',r.offerDone,r.offerStart);push('queuedToOwner',r.ownerStart,r.queued);
   push('rules',r.pgStart,r.ownerStart);push('pgCommit',r.pgDone,r.pgStart);
   push('commitToPublish',r.pub,r.pgDone);
   const last=[];
   for(let i=0;i<4;i++){
    push('peerIpc',r['peer'+i],r.pub);
    push('peerToWs',r['ws'+i],r['peer'+i]);push('wsToClient',r['client'+i],r['ws'+i]);
    if(Number.isFinite(r['client'+i]))last.push(r['client'+i]);
   }
   if(last.length===4)push('complete',Math.max(...last),r.sent);
  }
  const metrics=Object.fromEntries(Object.entries(channels).map(([k,v])=>{
   v.sort((a,b)=>a-b);const p=q=>v.length?Math.round(v[Math.ceil(q*v.length)-1]*10)/10:null;
   return [k,{n:v.length,p50:p(.5),p95:p(.95),p99:p(.99),max:p(1)}];
  }));
  return {selected,dropped,metrics};
 }
 return {mark,stats};
}
module.exports={now,sampled,makeMeter};
