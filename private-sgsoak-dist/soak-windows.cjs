'use strict';
// Bounded 12x5m time-window telemetry for one private 1h runner. Observes
// elapsed monotonic time (same clock for all samples), never a wall timestamp.
const WINDOW=300000, DURATION=3600000;
const limits=Object.freeze({roll:18000,rematch:18000,resume:300,skip:18000});
const names=Object.keys(limits);
const bounds=Object.freeze([25,50,75,100,125,150,175,200,250,300,400,500,750,1000,1500,2000,3000,5000,10000,20000,45000]);
function createReport(){
 const row=()=>({n:0,maxMs:0,buckets:Array(bounds.length+1).fill(0)});
 const grids=Array.from({length:DURATION/WINDOW},()=>Object.fromEntries(names.map(k=>[k,row()])));
 const totals=Object.fromEntries(names.map(k=>[k,0]));let last=0;
 return {
  add({kind,atMs,latencyMs}){
   if(!Object.hasOwn(limits,kind)||!Number.isFinite(atMs)||atMs<last||atMs>=DURATION||
    !Number.isFinite(latencyMs)||latencyMs<0||latencyMs>atMs||totals[kind]>=limits[kind])throw Error('invalid bounded soak sample');
   last=atMs;totals[kind]++;
   const r=grids[Math.floor(atMs/WINDOW)][kind];
   const i=bounds.findIndex(x=>latencyMs<=x);
   r.buckets[i<0?bounds.length:i]++;r.n++;r.maxMs=Math.ceil(Math.max(r.maxMs,latencyMs));
  },
  snapshot(){
   const summary=r=>{
    const percentile=p=>{
     if(!r.n)return null;
     const target=Math.ceil(p*r.n);let n=0;
     for(const [i,x] of r.buckets.entries()){
      n+=x;if(n>=target)return bounds[i]??r.maxMs;
     }
    };
    return {n:r.n,p95UpperMs:percentile(.95),p99UpperMs:percentile(.99),maxMs:r.n?r.maxMs:null};
   };
   return {minutesPerWindow:5,totals:{...totals},windows:grids.map((g,i)=>({index:i,...Object.fromEntries(names.map(k=>[k,summary(g[k])]))}))};
  }
 };
}
module.exports={createReport};
