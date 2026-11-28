'use strict';
// Native loopback substitutes only transport sockets and Auth peer responses.
// Real hosted parser, authentication decision, game store, and RLS execute.
const path=require('node:path');
const http=require('node:http');
const base=path.dirname(process.argv[1]);
const db=new URL(process.env.LUCKY_QA_WORKER_URL);
if(!process.send||process.env.PORT!=='0'||db.hostname!=='127.0.0.1'||db.pathname!=='/lucky_queue_qa'||
   !/^lucky_p5_w_[0-9a-f]{32}$/.test(db.username))throw Error('only disposable local QA child');
const cfg=require(path.join(base,'staging-free4-host.cjs'));
const parse=cfg.readHosted;
cfg.readHosted=(...args)=>{
 const host=parse(...args);
 if(!host||db.username!==host.scope.writerRole)throw Error('host profile failed to enable');
 const tls=host.poolOptions(); // verify pinned TLS configuration; no network connect to hosted
 if(!tls.ssl.rejectUnauthorized)throw Error('invalid TLS policy');
 return {...host,poolOptions:()=>({connectionString:db.toString(),max:tls.max,statement_timeout:1500})};
};
const ids=JSON.parse(process.env.LUCKY_QA_TICKETS);
global.fetch=async(url,opts)=>{
 if(url!=='https://tpwmcozkzlvolehozzri.supabase.co/auth/v1/user'||opts.redirect!=='error')
  throw Error('unexpected Auth transport destination');
 const uid=ids[opts.headers.authorization.slice('Bearer '.length)];
 if(!uid)return {ok:false};
 return {ok:true,json:async()=>({id:uid,aud:'authenticated',is_anonymous:false,email_confirmed_at:'fixture',
  app_metadata:{provider:'google'},identities:[{provider:'google',user_id:uid}]})};
};
const listen=http.Server.prototype.listen;
http.Server.prototype.listen=function(port,host){
 if(port!==0||host!=='0.0.0.0')throw Error('unexpected listener');
 this.once('listening',()=>process.send({port:this.address().port}));
 return listen.call(this,0,'127.0.0.1');
};

if(process.env.LUCKY_QA_PHASES==='1')require('./phase-probe.cjs').install(base,db);
