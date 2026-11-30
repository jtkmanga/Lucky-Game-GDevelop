'use strict';
// Pure calendar model; no endpoint, network, credentials or hosted controls.
const START=45000,HOUR=3600000,STOP=3480000,MAX_ACTIVE=3;
function nominal({rooms,spacing,until=HOUR}){
 if(!Number.isInteger(rooms)||rooms<1||rooms>250||!Number.isSafeInteger(spacing)||spacing<1)throw Error('invalid nominal bounds');
 const all=Array.from({length:rooms},(_,i)=>START+i*spacing);
 return {planned:rooms,due:all.filter(x=>x<until).length,lastDueMs:all.at(-1)};
}
function simulate(items,{spacing=12000,deadline=STOP}={}){
 if(!Array.isArray(items)||items.length!==250||
  !Number.isSafeInteger(deadline)||deadline<=START||deadline>HOUR||
  items.some((x,i)=>x.id!==i||!Number.isInteger(x.listener)||x.listener<0||x.listener>=40||
    !Number.isSafeInteger(x.readyMs)||x.readyMs<0||!Number.isSafeInteger(x.durationMs)||x.durationMs<1||x.durationMs>36000))throw Error('invalid model inputs');
 nominal({rooms:items.length,spacing});
 const rows=items.map((x,i)=>({...x,dueMs:START+spacing*i,earliest:Math.max(x.readyMs,START+spacing*i)}))
  .sort((a,b)=>a.earliest-b.earliest||a.id-b.id);
 const free=Array(MAX_ACTIVE).fill(0),listeners=new Map();
 const events=[],result=[];
 for(const x of rows){
  const slot=free.indexOf(Math.min(...free)),start=Math.max(x.earliest,free[slot],listeners.get(x.listener)??0);
  const finish=start+x.durationMs;
  if(finish>deadline){
   result.push({id:x.id,listener:x.listener,dueMs:x.dueMs,status:x.dueMs>=deadline?'not_due':'outside_window'});continue;
  }
  free[slot]=finish;listeners.set(x.listener,finish);
  events.push([start,1],[finish,-1]);
  result.push({id:x.id,listener:x.listener,dueMs:x.dueMs,startMs:start,finishMs:finish,deferred:start>x.dueMs,status:'modeled_complete'});
 }
 let peak=0,open=0;
 for(const [,d] of events.sort((a,b)=>a[0]-b[0]||a[1]-b[1])){open+=d;peak=Math.max(peak,open);}
 const started=result.filter(x=>x.startMs!==undefined);
 return {planned:items.length,due:result.filter(x=>x.dueMs<deadline).length,started:started.length,
  deferred:started.filter(x=>x.deferred).length,modeledComplete:started.length,outsideWindow:result.filter(x=>x.status==='outside_window').length,
  notDue:result.filter(x=>x.status==='not_due').length,peak,lastFinishMs:started.length?Math.max(...started.map(x=>x.finishMs)):null,
  rows:result.sort((a,b)=>a.id-b.id)};
}
module.exports={nominal,simulate};
