'use strict';
const path=require('node:path');
const root=path.resolve(process.env.LUCKY_REHEARSAL_RUNTIME)+path.sep;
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
const auth=require('./tickets.cjs').tickets(m,process.env.LUCKY_LOCAL_KEY);
const main=path.resolve(__dirname,root,'backend');
const config=require(path.join(main,'supabase/pg-tls-config.cjs'));
config.poolConnectionOptions=()=>({connectionString:db.toString(),max:3,connectionTimeoutMillis:1200,
 statement_timeout:1500,application_name:'lucky-sg100-local-'+side});
const rail=path.join(main,'railway');
require(path.join(rail,'shared-free-queue.cjs')).enableSharedQueue=()=>true;
require(path.join(rail,'remote-room-feed.cjs')).enableRoomFeed=()=>true;
require(path.join(rail,'roll-mailbox.cjs')).enableRollMailbox=()=>true;
// Deterministic terminal-boundary seed and dice for test only, never the
// packaged entrypoint. All actual turn validation and PG commits are original.
if(process.env.LUCKY_REHEARSAL_NATURAL!=='1'){
const rules=require(path.join(rail,'multi-board-rules.cjs')), create=rules.create;
rules.create=(names,mode,rng,board)=>{
 const game=create(names,mode,rng,board);
 game.players[1].pos=95;
 return game;
};
const crypto=require('node:crypto'), originalRandomInt=crypto.randomInt;
crypto.randomInt=function(...args){
 return args.length===2&&args[0]===1&&args[1]===7?5:originalRandomInt(...args);
};
}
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
  const gate=require(root+'startup-admission.cjs'),before=Date.now();
  const old="'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS no_scores";
  if(!gate.SQL.includes(old))throw Error('startup source drift');
  const sql=gate.SQL.replace(old,"'UPDATE,DELETE,TRUNCATE') AS no_scores");
  const rows=(await probe.query(sql)).rows;
  gate.verify(gate.expected(source),rows,before,Date.now());
 }finally{await probe.end();}
 require(root+'private-runtime-context.cjs').arm({m,side,auth,dsn:db.toString()});
 require(path.join(rail,'secure-server.cjs'));
}
start().catch(e=>{console.error(e.code||e.message);process.exit(1);});
