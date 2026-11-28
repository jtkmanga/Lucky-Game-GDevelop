'use strict';
// Isolated test-only overrides: ephemeral loopback, synthetic verifier, local
// connection config; actual game-store, room leases, rules and server run.
const path=require('node:path');
const http=require('node:http');
const base=path.dirname(require.main?.filename||process.argv[1]);
const db=new URL(process.env.LUCKY_QA_WORKER_URL);
if(!process.send||process.env.PORT!=='0'||db.hostname!=='127.0.0.1'||db.pathname!=='/lucky_queue_qa'||
   db.username!=='lucky_game_server_login'||Object.keys(process.env).some(k=>k.startsWith('RAILWAY_')))
 throw Error('only an isolated local QA child may run');
const identities=JSON.parse(process.env.LUCKY_QA_TICKETS);
const auth=require(path.join(base,'../auth/supabase-access-token.cjs'));
auth.readConfig=()=>({origin:'http://127.0.0.1',key:'synthetic-not-a-provider-key'});
auth.requirePlayerIdentity=async msg=>{
 if(!Object.hasOwn(identities,msg.accessToken))throw Error('unknown fixture session');
 return {uid:identities[msg.accessToken]};
};
const config=require(path.join(base,'../supabase/pg-tls-config.cjs'));
config.poolConnectionOptions=()=>({connectionString:db.toString(),max:5,connectionTimeoutMillis:1000,statement_timeout:1500});
const feed=require(path.join(base,'remote-room-feed.cjs'));
feed.enableRoomFeed=()=>true;
require(path.join(base,'roll-mailbox.cjs')).enableRollMailbox=()=>true;
require(path.join(base,'shared-free-queue.cjs')).enableSharedQueue=()=>true;
const listen=http.Server.prototype.listen;
http.Server.prototype.listen=function(port,host){
 if(port!==0||host!=='0.0.0.0')throw Error('unexpected listener');
 this.once('listening',()=>process.send({port:this.address().port}));
 return listen.call(this,0,'127.0.0.1');
};

// Optional loss after the REAL COMMIT, only on the allocator's checkout and
// only once per isolated process. No DB statements or fixtures are skipped.
if(process.env.LUCKY_QA_LOSE_ALLOC_ACK==='1'){
 const pg=require(require.resolve('pg',{paths:[base]}));
 const query=pg.Client.prototype.query;
 let fired=false;
 const allocators=new WeakSet();
 pg.Client.prototype.query=async function(text,...args){
  const result=await query.call(this,text,...args);
  if(typeof text==='string'&&text.includes('INSERT INTO qa_durable_match.seats'))allocators.add(this);
  if(text==='ROLLBACK')allocators.delete(this);
  if(text==='COMMIT'&&allocators.has(this)){
   allocators.delete(this);
   if(!fired){
    fired=true;
    console.log('QA_LOST_ALLOCATION_COMMIT_ACK');
    throw Error('QA lost allocation COMMIT acknowledgement');
   }
  }
  return result;
 };
}

// Add response latency, not a DB sleep. The real DB can continue running
// and locks stay held until the real COMMIT. No external traffic.
const simulated=Number(process.env.LUCKY_QA_RX_MS||0);
if(![0,35,80,140].includes(simulated))throw Error('unsupported local RTT scenario');
if(process.env.LUCKY_QA_MEASURE_RTT==='1'){
 const pg=require(require.resolve('pg',{paths:[base]}));
 const {performance}=require('node:perf_hooks');
 const query=pg.Client.prototype.query,held=new WeakMap();
 const metrics={acquired:0,deferred:0,waitMs:[],heldMs:[],queryErrors:{}};
 pg.Client.prototype.query=function(sql,...args){
  const start=performance.now();
  const observe=(err,r)=>{
   if(err){const k=err.code||'unknown';metrics.queryErrors[k]=(metrics.queryErrors[k]||0)+1;}
   if(!err&&typeof sql==='string'&&sql.startsWith('SELECT pg_')&&sql.includes('advisory_xact_lock(451750,1282)')){
    if(sql.startsWith('SELECT pg_try')&&r?.rows?.[0]?.acquired!==true)metrics.deferred++;
    else{metrics.acquired++;metrics.waitMs.push(performance.now()-start);held.set(this,performance.now());}
   }
   if(!err&&(sql==='COMMIT'||sql==='ROLLBACK')&&held.has(this)){
    metrics.heldMs.push(performance.now()-held.get(this));held.delete(this);
   }
  };
  const callback=args.at(-1);
  if(typeof callback==='function'){
   args[args.length-1]=function(err,r){observe(err,r);if(simulated)setTimeout(()=>callback.call(this,err,r),simulated);else callback.call(this,err,r);};
   return query.call(this,sql,...args);
  }
  return Promise.resolve(query.call(this,sql,...args)).then(r=>{
   observe(null,r);return simulated?new Promise(resolve=>setTimeout(resolve,simulated,r)):r;
  },err=>{observe(err);throw err;});
 };
 process.on('message',m=>{if(m?.op==='rtt-metrics')process.send({op:m.op,metrics});});
}

// Explicit test-controlled interleaving: hold and release a real watch
// snapshot, no mock queue state. Inert unless the local fixture asks.
if(process.env.LUCKY_QA_WATCH_INTERLEAVING==='1'){
 const mod=require(path.join(base,'shared-free-queue.cjs')),original=mod.allocator;
 let armed=false,registrationBlocked=false,releaseWatch=null,releaseRegister=null;
 mod.allocator=function(...args){
  const q=original(...args),watch=q.watch,register=q.register;
  q.register=async function(...qargs){
   if(!armed||registrationBlocked)return register.apply(this,qargs);
   registrationBlocked=true;
   process.send({op:'watch-race-register-blocked'});
   await new Promise(r=>{releaseRegister=r;});
   return register.apply(this,qargs);
  };
  q.watch=async function(entries){
   if(!armed||!registrationBlocked||entries.length!==1)return watch.call(this,entries);
   armed=false;
   const snapshot=await watch.call(this,entries);
   process.send({op:'watch-race-snapshot',n:entries.length});
   await new Promise(r=>{releaseWatch=r;});
   return snapshot;
  };
  return q;
 };
 process.on('message',m=>{
  if(m?.op==='watch-race-arm'){armed=true;process.send({op:m.op});}
  if(m?.op==='watch-race-release-register'){releaseRegister?.();releaseRegister=null;process.send({op:m.op});}
  if(m?.op==='watch-race-release'){releaseWatch?.();releaseWatch=null;process.send({op:m.op});}
 });
}
