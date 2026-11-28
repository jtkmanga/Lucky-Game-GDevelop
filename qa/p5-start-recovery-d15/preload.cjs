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

// Kill only the work process spawned by this disposable local fixture.
// Detect allocation by the trusted store's INSERT on the same PG client.
const phase=process.env.LUCKY_QA_STOP_ALLOC;
if(phase==='before'||phase==='after'){
 const pg=require(require.resolve('pg',{paths:[base]})),query=pg.Client.prototype.query;
 const pending=new WeakSet();
 pg.Client.prototype.query=async function(text,...args){
  if(text==='COMMIT'&&pending.has(this)){
   if(phase==='after')await query.call(this,text,...args);
   process.kill(process.pid,'SIGKILL');
   return new Promise(()=>{});
  }
  const r=await query.call(this,text,...args);
  if(typeof text==='string'&&text.includes('INSERT INTO qa_durable_match.seats'))pending.add(this);
  if(text==='ROLLBACK')pending.delete(this);
  return r;
 };
}

// QA-only counters for the fixed-duration forming probe. No player payload
// or connection details leave the disposable child.
if(phase==='off'){
 const pg=require(require.resolve('pg',{paths:[base]})),query=pg.Client.prototype.query;
 const counts={regular:0,formingExtra:0};
 let failExtra=0,holdBinding=false,resumeBinding=null;
 pg.Client.prototype.query=function(sql,...args){
  if(typeof sql==='string'&&sql.startsWith('SELECT q.uid AS subscriber_uid')){
   const binds=args[0];
   if(binds[3]?.some(Boolean))counts.regular++;
   else if(binds[2]?.some(Boolean)){
    counts.formingExtra++;
    if(failExtra>0){
     failExtra--;
     const error=Error('fixture extra feed unavailable'),callback=args.at(-1);
     if(typeof callback==='function'){queueMicrotask(()=>callback(error));return;}
     return Promise.reject(error);
    }
   }
  }
  if(holdBinding&&typeof sql==='string'&&sql.includes('INSERT INTO qa_roll_relay.connections')){
   holdBinding=false;
   const run=()=>query.call(this,sql,...args);
   process.send({op:'qa-binding-held'});
   const callback=args.at(-1);
   if(typeof callback==='function'){resumeBinding=run;return;}
   return new Promise((resolve,reject)=>{resumeBinding=()=>Promise.resolve(run()).then(resolve,reject);});
  }
  return query.call(this,sql,...args);
 };
 process.on('message',msg=>{
  if(msg?.op==='qa-hold-binding'){holdBinding=true;process.send({op:msg.op});}
  if(msg?.op==='qa-release-binding'){
   const resume=resumeBinding;resumeBinding=null;resume?.();process.send({op:msg.op});
  }
  if(msg?.op==='qa-feed-counts')process.send({op:msg.op,...counts});
  if(msg?.op==='qa-fail-extra-feed'){failExtra=msg.count;process.send({op:msg.op});}
 });
}
