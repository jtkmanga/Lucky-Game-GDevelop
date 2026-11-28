'use strict';
// Optional instrumentation for the existing disposable PostgreSQL rehearsal.
// No launch-time instrumentation is enabled and no payloads are logged.
const path=require('node:path');
const {performance}=require('node:perf_hooks');
const {setTimeout:delay}=require('node:timers/promises');
function install(base,db){
 if(!process.send||process.env.PORT!=='0'||db.hostname!=='127.0.0.1'||
    db.pathname!=='/lucky_queue_qa'||!/^lucky_p5_w_[0-9a-f]{32}$/.test(db.username))
  throw Error('isolated profile required');
 const rx=Number(process.env.LUCKY_QA_PHASE_RX||0),authMs=Number(process.env.LUCKY_QA_PHASE_AUTH||0);
 if(![0,35,80,140,220].includes(rx)||![0,900].includes(authMs))throw Error('invalid profile delay');
 let rows=[],armed=false; const limit=512;
 function record(name,ms,outcome){if(armed&&rows.length<limit)rows.push([name,Math.round(ms*10)/10,outcome]);}
 function observe(obj,prop,label=prop,kind=()=> 'ok'){
  const f=obj[prop];
  obj[prop]=async function(...args){
   const started=performance.now();
   try{const result=await f.apply(this,args);record(label,performance.now()-started,kind(result));return result;}
   catch(e){record(label,performance.now()-started,'error');throw e;}
  };
 }
 const host=require(path.join(base,'staging-free4-host.cjs'));
 const fetchFixture=global.fetch; // already strict-allowlisted by the hosted preload
 global.fetch=async(...args)=>{if(armed&&authMs)await delay(authMs,undefined,{signal:args[1]?.signal});return fetchFixture(...args);};
 observe(host,'authenticate','authVerify');
 const mod=require(path.join(base,'../supabase/game-store.cjs')),store=mod.createRailwayStore;
 mod.createRailwayStore=function(...args){
  const s=store(...args);
  for(const p of ['player','acquireRoomLease','loadRoom'])observe(s,p,p,x=>x?'ok':'empty');
  for(const p of ['one','batch'])if(typeof s.readRemoteRoomFeed?.[p]==='function')observe(s.readRemoteRoomFeed,p,'feed.'+p,x=>x?'ok':'empty');
  observe(s.rollMailbox,'bind','relay.bind',x=>x?'ok':'empty');
  observe(s.rollMailbox,'refreshStartSeats','relay.refreshStartSeats');
  observe(s.rollMailbox,'beginClock','relay.beginClock',x=>x.length?'armed':'none');
  const queue=s.sharedQueue;
  s.sharedQueue=function(...qargs){
   const q=queue.apply(this,qargs);
   observe(q,'register');observe(q,'watch','watch',x=>x===null?'deferred':'ok');
   observe(q,'allocate','allocate',x=>x?.deferred?'deferred':x?.replay?'replay':x?.roomId?'created':'empty');
   return q;
  };
  return s;
 };
 const pg=require(require.resolve('pg',{paths:[base]})),query=pg.Client.prototype.query;
 pg.Client.prototype.query=function(sql,...args){
  if(!armed||!rx)return query.call(this,sql,...args);
  const cb=args.at(-1);
  if(typeof cb==='function'){
   args[args.length-1]=function(...x){const that=this;setTimeout(()=>cb.apply(that,x),rx);};
   return query.call(this,sql,...args);
  }
  return query.call(this,sql,...args).then(x=>delay(rx,x),async e=>{await delay(rx);throw e;});
 };
 process.on('message',m=>{
  if(m?.op==='phase-arm'){rows=[];armed=true;process.send({op:m.op});}
  if(m?.op==='phase-read'){armed=false;process.send({op:m.op,rows,clipped:rows.length===limit});}
 });
}
module.exports={install};
