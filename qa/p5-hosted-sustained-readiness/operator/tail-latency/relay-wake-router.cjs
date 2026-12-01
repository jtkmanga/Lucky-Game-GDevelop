'use strict';
const {performance}=require('node:perf_hooks');
function createWakeRouter(){
 const live=new Map(),last=new Map();
 const counts={offered:0,forwarded:0,coalesced:0};
 return {register(child,id){
  live.set(id,child);child.once('exit',()=>{if(live.get(id)===child){live.delete(id);last.delete(id);}});
  child.on('message',m=>{
   if(m?.op!=='qaRelayWake'||live.get(id)!==child)return;
   counts.offered++;const target=live.get(m.owner);
   if(!target?.connected||target===child)return;
   const at=performance.now();
   if(at-(last.get(m.owner)??-Infinity)<8){counts.coalesced++;return;}
   last.set(m.owner,at);
   try{target.send({op:'qaRelayWake',owner:m.owner},()=>{});counts.forwarded++;}catch{}
  });
 },stats:()=>({...counts})};
}
module.exports={createWakeRouter};
