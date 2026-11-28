'use strict';
// Isolated test-only overrides: ephemeral loopback, synthetic verifier, local
// connection config; actual game-store, room leases, rules and server run.
const path=require('node:path');
const http=require('node:http');
const base=path.dirname(require.main?.filename||process.argv[1]);
const db=new URL(process.env.LUCKY_QA_WORKER_URL);
if(!process.send||process.env.PORT!=='0'||db.hostname!=='127.0.0.1'||db.pathname!=='/lucky_queue_qa'||
   db.username!=='lucky_p5_qa_write_lab'||Object.keys(process.env).some(k=>k.startsWith('RAILWAY_')))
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

const scope=require(path.join(base,'staging-free4-scope.cjs'));
scope.loadScope=()=>scope.scopeConfig(JSON.parse(process.env.LUCKY_QA_SCOPE_JSON));
