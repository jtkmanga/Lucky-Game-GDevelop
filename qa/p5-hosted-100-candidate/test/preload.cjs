'use strict';
const path=require('node:path'),fs=require('node:fs');
const root=['../private-sg100-dist','../../../private-sg100-dist'].map(p=>path.resolve(__dirname,p))
 .find(p=>fs.existsSync(path.join(p,'compiled-run.json')))+path.sep;
const http=require('node:http');
const db=new URL(process.env.LUCKY_LOCAL_WRITER);
const source=JSON.parse(process.env.LUCKY_LOCAL_SCOPE);
const compiled=require(root+'compiled-run.json');
if(!process.send||process.env.PORT!=='0'||db.hostname!=='127.0.0.1'||db.pathname!=='/lucky_catalog_qa'||
   db.username!==compiled.role||source.run!==compiled.run||
   Object.keys(process.env).some(k=>k.startsWith('RAILWAY_')))throw Error('loopback fixture only');
const setup=require(root+'private-qa-contract.cjs');
const m=setup.manifest(source,{loopback:true});
const side=process.env.LUCKY_LOCAL_SIDE;
const auth=setup.tickets(m,process.env.LUCKY_LOCAL_KEY);
const main=path.resolve(__dirname,root,'backend');
const config=require(path.join(main,'supabase/pg-tls-config.cjs'));
config.poolConnectionOptions=()=>({connectionString:db.toString(),max:3,connectionTimeoutMillis:1200,
 statement_timeout:1500,application_name:'lucky-sg100-local-'+side});
const rail=path.join(main,'railway');
require(path.join(rail,'shared-free-queue.cjs')).enableSharedQueue=()=>true;
require(path.join(rail,'remote-room-feed.cjs')).enableRoomFeed=()=>true;
require(path.join(rail,'roll-mailbox.cjs')).enableRollMailbox=()=>true;
const listen=http.Server.prototype.listen;
http.Server.prototype.listen=function(port,host){
 if(port!==0||host!=='::')throw Error('loopback fixture only');
 this.once('listening',()=>process.send({port:this.address().port}));
 return listen.call(this,0,'127.0.0.1');
};
async function start(){
 const {Client}=require('pg');
 const probe=new Client({connectionString:db.toString(),connectionTimeoutMillis:1000});
 try{
  await probe.connect();
  await require(root+'startup-admission.cjs').proveStartup(probe,source);
 }finally{await probe.end();}
 require(root+'private-runtime-context.cjs').arm({m,side,auth,dsn:db.toString()});
 require(path.join(rail,'secure-server.cjs'));
}
start().catch(e=>{console.error(e.code||e.message);process.exit(1);});
