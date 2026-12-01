'use strict';
const path=require('node:path');
const root=path.resolve(process.env.LUCKY_REHEARSAL_RUNTIME)+path.sep;
const http=require('node:http');
const db=new URL(process.env.LUCKY_LOCAL_WRITER);
const source=JSON.parse(require('node:fs').readFileSync(process.env.LUCKY_LOCAL_SCOPE_FILE,'utf8'));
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
const {Pool,Client}=require('pg'),{performance}=require('node:perf_hooks');
const samples=[],streams=new Set();let checkoutErrors=0,peakWaiting=0;
const connect=Pool.prototype.connect;
const queryCounts=Object.create(null);
const originalQuery=Client.prototype.query;
Client.prototype.query=function(query,...rest){
 const sql=typeof query==='string'?query:query?.text;
 if(typeof sql==='string'){
  let key=sql.includes('DELETE FROM lg_p5p_relay.commands')&&sql.includes('interval')?'mailbox_gc':
   sql.includes('SELECT m.* FROM lg_p5p_relay.commands')?'mailbox_ready':
   sql.includes('AS subscriber_uid')&&sql.includes('q.delivered')?'seat_feed':
   sql.includes('lg_p5p_relay.owner_pulse')?'owner_pulse':
   sql.includes('lg_p5p_queue.')?'match_queue':'other';
  queryCounts[key]=(queryCounts[key]??0)+1;
 }
 return originalQuery.call(this,query,...rest);
};
// Instrument the pinned pg protocol receiver only inside the disposable fixture.
// Count DataRow message bytes (including one-byte type prefix); do not retain values.
const rowGroups=Object.create(null),rowKind=new WeakMap(),originalRow=Client.prototype._handleDataRow;
Client.prototype._handleDataRow=function(m){
 const active=this._getActiveQuery();
 if(active){
  let kind=rowKind.get(active);
  if(!kind){
   const sql=active.text??'';
   if((sql.includes('AS subscriber_uid')||sql.includes('AS request_slot'))&&sql.includes('q.delivered')){
    kind={type:'feed',gameIndex:active._result.fields.findIndex(f=>f.name==='game_state')};
    if(kind.gameIndex<0)throw Error('feed projection row schema changed');
    kind.shape=active.values?.[0]?.length===1?'one':'batch';
    kind.stateSlotIndex=active._result.fields.findIndex(f=>f.name==='state_slot');
   }else if(sql.includes('RETURNING')&&sql.includes('lg_p5p_game.rooms'))kind={type:'roomWrite'};
   else if(sql.includes('SELECT * FROM lg_p5p_game.rooms'))kind={type:'roomLoad'};
   else if(sql.includes('lg_p5p_relay.'))kind={type:'relayOther'};
   else if(sql.includes('lg_p5p_queue.'))kind={type:'queueOther'};
   else kind={type:'other'};
   rowKind.set(active,kind);
  }
  const key=kind.type==='feed'?'feed_'+kind.shape+(m.fields[kind.gameIndex]===null?(kind.stateSlotIndex>=0&&m.fields[kind.stateSlotIndex]!==null?'_shared_ref':'_unchanged'):'_with_state'):kind.type;
  const bucket=rowGroups[key]??={rows:0,bytes:0};
  bucket.rows++;bucket.bytes+=m.length+1;
 }
 return originalRow.call(this,m);
};
Pool.prototype.connect=function(callback){
 const start=performance.now(),pool=this;
 const measure=(err,client)=>{if(err)checkoutErrors++;else {samples.push(performance.now()-start);if(client.connection?.stream)streams.add(client.connection.stream);}};
 if(typeof callback==='function'){
  const r=connect.call(this,(err,...rest)=>{measure(err,rest[0]);callback(err,...rest);});
  peakWaiting=Math.max(peakWaiting,pool.waitingCount);return r;
 }
 const r=connect.call(this);peakWaiting=Math.max(peakWaiting,pool.waitingCount);
 return r.then(v=>{measure(null,v);return v;},err=>{measure(err);throw err;});
};
function poolMetrics(){
 const x=samples.toSorted((a,b)=>a-b);
 const pct=p=>Math.round((x[Math.ceil(x.length*p)-1]??0)*100)/100;
 return {priority:globalThis.luckyPriorityPoolStats?.(),deltaMetrics:globalThis.luckyDeltaMetrics,rss:process.memoryUsage().rss,cpu:process.cpuUsage(),queryCounts,checkouts:x.length,checkoutErrors,peakWaiting,p95Ms:pct(.95),p99Ms:pct(.99),maxMs:pct(1),
  pgReceived:[...streams].reduce((n,s)=>n+(s.bytesRead||0),0),
  pgSent:[...streams].reduce((n,s)=>n+(s.bytesWritten||0),0),rowGroups};
}
process.once('SIGTERM',()=>process.send(poolMetrics()));
process.on('message',m=>{if(m?.op==='poolMetrics')process.send({...poolMetrics(),sampleId:m.id});});
config.poolConnectionOptions=()=>({connectionString:db.toString(),max:2,connectionTimeoutMillis:1200,
 statement_timeout:1500,application_name:'lucky-sg100-local-'+side});
const rail=path.join(main,'railway');
require(path.join(rail,'shared-free-queue.cjs')).enableSharedQueue=()=>true;
require(path.join(rail,'remote-room-feed.cjs')).enableRoomFeed=()=>true;
require(path.join(rail,'roll-mailbox.cjs')).enableRollMailbox=()=>true;
const listen=http.Server.prototype.listen;
http.Server.prototype.listen=function(port,host){
 if(port!==0||host!=='::')throw Error('loopback fixture only');
 this.once('listening',()=>process.send({port:this.address().port,owner:globalThis.luckyLocalProbeOwner}));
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
