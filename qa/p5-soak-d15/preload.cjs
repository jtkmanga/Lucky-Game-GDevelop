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
config.poolConnectionOptions=()=>({connectionString:db.toString(),max:5,application_name:'lucky-p5-soak',connectionTimeoutMillis:1000,statement_timeout:1500});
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

const {performance}=require('node:perf_hooks');
const pg=require(require.resolve('pg',{paths:[base]}));
const metrics={pool:[],locks:[],optionalLocks:[],startupSeat:[],startupArm:[],startupRead:[],observerFeed:[]};
function record(dest,start){
 if(dest.length<30000)dest.push(performance.now()-start);
}
function wrap(obj,name,series){
 const base=obj[name];
 obj[name]=function(...args){
  const dest=series(args);if(!dest)return base.apply(this,args);
  const start=performance.now(),tail=args.length-1;
  if(typeof args[tail]==='function'){
   const cb=args[tail];
   args[tail]=function(...out){record(dest,start);return cb.apply(this,out);};
   return base.apply(this,args);
  }
  try{return Promise.resolve(base.apply(this,args)).finally(()=>record(dest,start));}
  catch(error){record(dest,start);throw error;}
 };
}
wrap(pg.Pool.prototype,'connect',()=>metrics.pool);
wrap(pg.Client.prototype,'query',a=>{
 const q=a[0];if(typeof q!=='string')return null;
 if(q.startsWith('SELECT q.uid AS subscriber_uid'))return metrics.observerFeed;
 if(q.startsWith('SELECT pg_try_advisory_xact_lock'))return metrics.optionalLocks;
 if(q.startsWith('SELECT pg_advisory_xact_lock'))return metrics.locks;
 if(q.startsWith('UPDATE qa_roll_relay.connections c'))return metrics.startupSeat;
 if(q.includes('i(id,epoch,eligible)'))return metrics.startupArm;
 if(q.startsWith('SELECT r.room_id,r.lease_epoch::text,r.deadline_ms::text,r.status'))return metrics.startupRead;
 return null;
});
process.on('message',m=>{
 if(m?.op==='qa-stats'&&process.connected)process.send({op:'qa-stats',metrics});
});
