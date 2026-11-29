'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {fork}=require('node:child_process'),{once,EventEmitter}=require('node:events');
const {setTimeout:sleep}=require('node:timers/promises');
const {performance}=require('node:perf_hooks'),path=require('node:path');
const {Client}=require('pg'),{WebSocket}=require('ws');
const {render}=require('./catalog.cjs'),{tickets}=require('./tickets.cjs');
const root=path.resolve(process.env.LUCKY_REHEARSAL_RUNTIME);
const {manifest}=require(path.join(root,'private-qa-contract.cjs'));
const {run,role,runtimeBase}=require(path.join(root,'compiled-run.json'));
const u=new URL(process.env.LUCKY_CATALOG_OPERATOR_URL);
a.equal(u.hostname,'127.0.0.1');a.equal(u.pathname,'/lucky_catalog_qa');a.equal(u.username,'lucky_catalog_operator');
async function within(p,ms,why){
 const ac=new AbortController();
 try{return await Promise.race([p,sleep(ms,null,{signal:ac.signal}).then(()=>{throw Error(why);})]);}
 finally{ac.abort();}
}
test('shared Free4: terminal settlement, same-socket rematch, and UID resume across listeners',{timeout:27000},async t=>{
 const op=new Client({connectionString:u.href,connectionTimeoutMillis:1200});
 await op.connect();t.after(()=>op.end());
 const roster=Array.from({length:100},()=>randomUUID()), ref='tpwmcozkzlvolehozzri';
 const catalog={run,ref,db:'lucky_catalog_qa',uids:roster};
 const {sql}=render(catalog,'prepare');await op.query(sql);
 const marker=(await op.query('SELECT intake_stop,expiry FROM lg_p5p_scope.marker')).rows[0];
 const password=randomBytes(20).toString('hex');
 await op.query(`ALTER ROLE ${role} LOGIN PASSWORD '${password}' VALID UNTIL '${marker.expiry.toISOString()}'`);
 const dsn=new URL(u.href);dsn.username=role;dsn.password=password;
 const scope={run,ref,runtimeBase,roster,intake:+marker.intake_stop,expiry:+marker.expiry,timer:1200,
  armedAt:Date.now()-1000,project:'5d695e45-30fe-4b08-b0d0-0b0d250937eb',releaseSha:'a'.repeat(40),region:'asia-southeast1-eqsg3a',
  environmentName:'qa-sg100-'+run.slice(0,8),environment:randomUUID(),services:{a:randomUUID(),b:randomUUID(),runner:randomUUID()},
  maxRooms:25,maxConnections:100,maxTurns:4,urls:['ws://127.0.0.1:1111/ws','ws://127.0.0.1:1112/ws']};
 const key=randomBytes(32).toString('hex');
 const children=[];
 async function listener(side){
  const c=fork(path.join(__dirname,'preload.cjs'),[],{env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,
   LUCKY_REHEARSAL_RUNTIME:root,PORT:'0',LUCKY_LOCAL_WRITER:dsn.href,LUCKY_LOCAL_SCOPE:JSON.stringify(scope),
   LUCKY_LOCAL_SIDE:side,LUCKY_LOCAL_KEY:key},stdio:['ignore','ignore','pipe','ipc']});
  const end=once(c,'exit');
  children.push({c,end});
  let log='';c.stderr.on('data',b=>{log=(log+b).slice(-2500);});
  t.after(async()=>{if(c.exitCode===null&&c.signalCode===null)c.kill('SIGKILL');await end;});
  const [{port}]=await within(Promise.race([once(c,'message'),end.then(()=>{throw Error('worker exited: '+log);})]),5000,'worker boot timeout');
  a.equal((await fetch('http://127.0.0.1:'+port+'/health',{signal:AbortSignal.timeout(1500)})).status,200);
  return {side,log:()=>log,url:'ws://127.0.0.1:'+port+'/ws'};
 }
 const [left,right]=await Promise.all(['a','b'].map(listener));
 const m=manifest({...scope,urls:[left.url,right.url]},{loopback:true}),auth=tickets(m,key);
 async function socket(server,i){
  const uid=roster[i],both=new EventEmitter(),inbox=[];
  const ws=new WebSocket(server.url,{handshakeTimeout:2000,headers:{'x-lucky-qa-admission':auth.header(server.side)},followRedirects:false});
  ws.on('message',b=>{inbox.push(JSON.parse(b));both.emit('new');});ws.on('error',()=>{});
  t.after(()=>ws.terminate());
  await within(once(ws,'open'),2200,'socket boot');
  return {server,uid,ws,inbox,send:msg=>ws.send(JSON.stringify(msg)),join(room){
    const p={type:'join',mode:'free',name:'Rehearsal '+i,accessToken:auth.issue(uid,server.side,room??null),...(room?{resumeRoomId:room}:{})};
    ws.send(JSON.stringify(p));
   },async wait(pred,from=0,ms=5000,allowError=false){
    let cb;const p=new Promise((resolve,reject)=>{
     cb=()=>{for(const x of inbox.slice(from)){if(!allowError&&x.type==='error')return reject(Error(x.message));if(pred(x))return resolve(x);}};
     both.on('new',cb);cb();
    });
    try{return await within(p,ms,'state deadline reached');}catch(e){throw Error(e.message+' / '+[left,right].map(w=>w.log()).join(' / '));}finally{both.off('new',cb);}
   }};
 }
 const playing=await Promise.all([left,right,left,right].map(socket));
 const openedAt=performance.now();
 for(const s of playing)s.join();
 const start=await Promise.all(playing.map(s=>s.wait(x=>x.type==='state'&&x.event.type==='start')));
 const room=start[0].roomId,firstJoinMs=performance.now()-openedAt;
 a.ok(start.every(p=>p.roomId===room&&p.revision===0));
 const order=Array.from({length:4});
 start.forEach((f,i)=>{order[f.seat]=i;});a.equal(new Set(order).size,4);
 async function roll(sockets,roomId,actor,revision){
  const w=sockets[actor];await sleep(140);
  const offsets=sockets.map(x=>x.inbox.length), sent=performance.now();
  w.send({type:'roll'});
  const got=await Promise.all(sockets.map((s,i)=>s.wait(x=>x.type==='state'&&x.roomId===roomId&&x.revision===revision,offsets[i])));
  a.ok(got.every((p,i)=>p.seat===i&&p.event.actor===actor&&p.event.type==='roll'));
  got.forEach(p=>{a.deepEqual(p.game,got[0].game);a.equal(p.deadline,got[0].deadline);});
  return {state:got[0],ms:performance.now()-sent};
 }
 // A second live room must survive the first room's turnover untouched.
 const parallel=await Promise.all([left,right,left,right].map((server,i)=>socket(server,i+4)));
 for(const x of parallel)x.join();
 const other=await Promise.all(parallel.map(x=>x.wait(p=>p.event?.type==='start')));
 const otherId=other[0].roomId, otherBySeat=Array(4);
 other.forEach((f,i)=>{a.equal(f.roomId,otherId);otherBySeat[f.seat]=parallel[i];});
 a.notEqual(otherId,room);
 const bySeat=order.map(i=>playing[i]);
 const r1=await roll(bySeat,room,0,1);a.equal(r1.state.game.over,false);
 const mover=bySeat[1],closed=once(mover.ws,'close');mover.ws.close();await within(closed,1500,'old socket remains');
 const newOne=await socket(mover.server===left?right:left,order[1]);
 const resumeAt=performance.now();newOne.join(room);
 const resume=await newOne.wait(x=>x.event?.type==='resume');
 const resumeMs=performance.now()-resumeAt;
 a.deepEqual([resume.roomId,resume.seat,resume.revision,resume.deadline],[room,1,1,r1.state.deadline]);
 a.deepEqual(resume.game,r1.state.game);
 bySeat[1]=newOne;
 const r2=await roll(bySeat,room,1,2);
 a.deepEqual([r2.state.game.over,r2.state.game.winner,r2.state.game.players[1].score,r2.state.deadline],[true,1,10,null]);
 const rematchAt=performance.now();
 const offsets=bySeat.map(s=>s.inbox.length);
 for(const s of bySeat){a.equal(s.ws.readyState,WebSocket.OPEN);s.join();}
 const after=await Promise.all(bySeat.map((s,i)=>s.wait(p=>p.event?.type==='start'&&p.roomId!==room,offsets[i])));
 const rematchMs=performance.now()-rematchAt, next=after[0].roomId;
 a.notEqual(next,room);a.equal(new Set(after.map(x=>x.seat)).size,4);
 for(const p of after){
  a.equal(p.revision,0);a.equal(p.roomId,next);a.equal(p.game.over,false);
  a.ok(p.game.players.every(s=>s.score===0));
 }
 const oldAsk=await socket(mover.server,order[1]);oldAsk.join(room);
 await oldAsk.wait(x=>x.type==='error',0,1800,true);
 a.ok(!oldAsk.inbox.some(p=>p.type==='state'||p.type==='waiting'));
 const orderNext=Array.from({length:4});
 after.forEach((f,i)=>{orderNext[f.seat]=bySeat[i];});
 const [r3, otherRoll]=await Promise.all([roll(orderNext,next,0,1),roll(otherBySeat,otherId,0,1)]);
 a.ok(otherRoll.state.game.players.every(p=>p.score===0));
 for(const x of parallel)a.ok(x.inbox.filter(p=>p.type==='state').every(p=>p.roomId===otherId));
 a.equal(r3.state.game.over,false);
 const q=async(sql,args=[]) => (await op.query(sql,args)).rows;
 a.deepEqual(await q('SELECT room_id::text id,status,revision::int rev FROM lg_p5p_game.rooms WHERE room_id<>$1 ORDER BY revision',[otherId]),[
  {id:next,status:'playing',rev:1},{id:room,status:'finished',rev:2}]);
 a.deepEqual(await q('SELECT room::text id,retired FROM lg_p5p_scope.rooms WHERE room<>$1 ORDER BY retired',[otherId]),
  [{id:next,retired:false},{id:room,retired:true}]);
 a.deepEqual(await q("SELECT game_id::text id,uid::text uid,kind,points::int FROM lg_p5p_game.score_events"),[{id:room,uid:mover.uid,kind:'win',points:10}]);
 a.deepEqual(await q('SELECT room_id::text id,revision::int rev,actor_index actor,jsonb_array_length(award_events) awards FROM lg_p5p_game.turn_receipts WHERE room_id<>$2 ORDER BY room_id=$1 DESC,revision',[room,otherId]),
  [{id:room,rev:1,actor:0,awards:0},{id:room,rev:2,actor:1,awards:1},{id:next,rev:1,actor:0,awards:0}]);
 a.deepEqual(await q("SELECT (SELECT count(*)::int FROM lg_p5p_relay.connections WHERE room_id=$1) old_bindings,(SELECT count(*)::int FROM lg_p5p_relay.commands) commands,(SELECT count(*)::int FROM lg_p5p_queue.waiting) waiting",( [room] )),[{old_bindings:0,commands:0,waiting:0}]);
 a.deepEqual(await q("SELECT status,revision::int rev FROM lg_p5p_game.rooms WHERE room_id=$1",[otherId]),[{status:'playing',rev:1}]);
 a.equal((await q("SELECT count(*)::int n FROM lg_p5p_game.turn_receipts"))[0].n,4);
 for(const {c} of children)c.kill('SIGTERM');
 for(const {end} of children)a.deepEqual(await within(end,3800,'worker shutdown'),[0,null]);
 await op.query(render(catalog,'retire').sql);await op.query(render(catalog,'drop').sql);
 const [zero]=await q("SELECT (SELECT count(*)::int FROM pg_namespace WHERE nspname LIKE 'lg_p5p_%') schemas,(SELECT count(*)::int FROM pg_roles WHERE rolname LIKE 'lg_p5p_%') roles,(SELECT count(*)::int FROM pg_stat_activity WHERE usename LIKE 'lg_p5p_%') sessions");
 a.deepEqual(zero,{schemas:0,roles:0,sessions:0});
 a.deepEqual(await q('SELECT status FROM game.rooms'),[{status:'previous-staging'}]);
 const ms=n=>Math.round(n);
 t.diagnostic('REMATCH_PROOF '+JSON.stringify({matches:2,parallelRoomStayedIsolated:true,totalRooms:3,totalDurableReceipts:4,sameSockets:4,crossListenerResume:1,initialJoinMs:ms(firstJoinMs),resumeMs:ms(resumeMs),rematchMs:ms(rematchMs),
  rollSamplesMs:[r1,r2,r3].map(r=>ms(r.ms)),durableReceipts:3,winAwards:1,winPoints:10,oldRoomRejected:true,oldRelayBindings:0,zero}));
});
