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
test('staggered Free4 turnover on 25 rooms across two listeners',{timeout:28000},async t=>{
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
  ws.on('message',b=>{if(inbox.length>=256)return ws.terminate();inbox.push({...JSON.parse(b),seen:performance.now()});both.emit('new');});ws.on('error',()=>{});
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
 const clients=await Promise.all(roster.map((_,i)=>socket(i%2?right:left,i)));
 const q=async(sql,args=[]) => (await op.query(sql,args)).rows;
 const started=performance.now(), join=[], rematch=[], roll=[], terminal=[], waveChecks=[];
 let synchronizedStates=0,mixedFirst=0,mixedNext=0;
 function group(sockets,payloads){
  const byRoom=new Map();
  sockets.forEach((s,i)=>{
   const p=payloads[i];a.equal(p.revision,0);a.equal(p.game.over,false);
   a.ok(p.game.players.every(x=>x.score===0));
   const r=byRoom.get(p.roomId)||{id:p.roomId,clients:Array(4).fill(null),p:Array(4).fill(null)};
   a.equal(r.clients[p.seat],null);r.clients[p.seat]=s;r.p[p.seat]=p;byRoom.set(p.roomId,r);
  });
  for(const r of byRoom.values()){
   a.ok(r.clients.every(Boolean));
   a.ok(r.p.every(p=>p.deadline===r.p[0].deadline));
   for(const p of r.p)a.deepEqual(p.game,r.p[0].game);
  }
  synchronizedStates+=sockets.length;
  return [...byRoom.values()];
 }
 async function joinTogether(sockets,oldRooms){
  const offsets=sockets.map(s=>s.inbox.length), t=performance.now();
  for(const s of sockets){a.equal(s.ws.readyState,WebSocket.OPEN);s.join();}
  const status=await Promise.all(sockets.map((s,i)=>s.wait(p=>p.event?.type==='start'&&!oldRooms.has(p.roomId),offsets[i],9000)));
  (oldRooms.size?rematch:join).push(...status.map(p=>p.seen-t));
  return group(sockets,status);
 }
 async function move(r,actor,revision,won){
  const offsets=r.clients.map(s=>s.inbox.length),t=performance.now();
  r.clients[actor].send({type:'roll'});
  const got=await Promise.all(r.clients.map((s,i)=>s.wait(p=>p.type==='state'&&p.roomId===r.id&&p.event?.type==='roll'&&p.revision===revision,offsets[i])));
  for(const [i,p] of got.entries()){
   a.equal(p.seat,i);a.equal(p.event.actor,actor);a.equal(p.deadline,got[0].deadline);a.deepEqual(p.game,got[0].game);
   a.equal(p.game.over,won);
   if(won)a.deepEqual([p.game.winner,p.game.players[actor].score,p.deadline],[actor,10,null]);
  }
  synchronizedStates+=4;
  (won?terminal:roll).push(Math.max(...got.map(p=>p.seen))-t);
 }
 const rooms=await joinTogether(clients,new Set());a.equal(rooms.length,25);
 const firstIds=new Set(rooms.map(x=>x.id)),nextIds=new Set();
 const mixed=r=>new Set(r.clients.map(s=>s.server.side)).size>1;
 mixedFirst=rooms.filter(mixed).length;
 await sleep(150);
 await Promise.all(rooms.map(r=>move(r,0,1,false)));
 const preTurnoverMs=performance.now()-started;
 for(let wave=0;wave<5;wave++){
  const finishing=rooms.slice(wave*5,wave*5+5);
  // Finish and allocate only five rooms in a wave while the other 20
  // retain their rooms. Every account stays on its current socket.
  await Promise.all(finishing.map(r=>move(r,1,2,true)));
  await sleep(160);
  const next=await joinTogether(finishing.flatMap(r=>r.clients),firstIds);a.equal(next.length,5);
  for(const r of next){a.ok(!nextIds.has(r.id));nextIds.add(r.id);}
  mixedNext+=next.filter(mixed).length;
  await sleep(150);
  await Promise.all(next.map(r=>move(r,0,1,false)));
  const [counts]=await q(`SELECT count(*) FILTER(WHERE status='playing')::int active,
   count(*) FILTER(WHERE status='finished')::int terminal,
   count(*)::int total FROM lg_p5p_game.rooms`);
  a.deepEqual(counts,{active:25,terminal:(wave+1)*5,total:25+(wave+1)*5});
  a.ok(clients.every(s=>s.ws.readyState===WebSocket.OPEN));
  waveChecks.push({...counts,elapsedMs:Math.ceil(performance.now()-started)});
 }
 a.equal(nextIds.size,25);
 // Every player saw only the initial room and their one legitimate rematch.
 for(const s of clients){
  const sequence=s.inbox.filter(p=>p.type==='state');
  a.deepEqual(sequence.map(p=>p.revision),[0,1,2,0,1]);
  a.ok(sequence.slice(0,3).every(p=>p.roomId===sequence[0].roomId));
  a.ok(sequence.slice(3).every(p=>p.roomId===sequence[3].roomId));
  a.notEqual(sequence[0].roomId,sequence[3].roomId);
 }
 const [checks]=await q(`SELECT
  (SELECT count(*)::int FROM lg_p5p_game.turn_receipts) receipts,
  (SELECT count(*)::int FROM lg_p5p_game.turn_receipts WHERE event_type='roll') rolls,
  (SELECT count(*)::int FROM lg_p5p_game.score_events WHERE kind='win' AND points=10) wins,
  (SELECT count(*)::int FROM lg_p5p_game.score_events) awards,
  (SELECT count(*)::int FROM lg_p5p_relay.connections WHERE room_id=ANY($1::uuid[])) old_bindings,
  (SELECT count(*)::int FROM lg_p5p_relay.commands) commands,
  (SELECT count(*)::int FROM lg_p5p_queue.waiting) waiting,
  (SELECT count(*)::int FROM lg_p5p_scope.rooms WHERE retired) retired`,[[...firstIds]]);
 a.deepEqual(checks,{receipts:75,rolls:75,wins:25,awards:25,old_bindings:0,commands:0,waiting:0,retired:25});
 a.deepEqual(await q(`SELECT count(*)::int n FROM lg_p5p_game.score_events s
 JOIN lg_p5p_scope.rooms r ON r.room=s.game_id WHERE r.retired AND s.uid::text=r.members[2]`),[{n:25}]);
 for(const {c} of children)c.kill('SIGTERM');
 for(const {end} of children)a.deepEqual(await within(end,3800,'worker shutdown'),[0,null]);
 await op.query(render(catalog,'retire').sql);await op.query(render(catalog,'drop').sql);
 const [zero]=await q("SELECT (SELECT count(*)::int FROM pg_namespace WHERE nspname LIKE 'lg_p5p_%') schemas,(SELECT count(*)::int FROM pg_roles WHERE rolname LIKE 'lg_p5p_%') roles,(SELECT count(*)::int FROM pg_stat_activity WHERE usename LIKE 'lg_p5p_%') sessions");
 a.deepEqual(zero,{schemas:0,roles:0,sessions:0});
 a.deepEqual(await q('SELECT status FROM game.rooms'),[{status:'previous-staging'}]);
 const stat=v=>{
  const s=v.toSorted((a,b)=>a-b);
  return {n:s.length,p95:Math.ceil(s[Math.ceil(.95*s.length)-1]),p99:Math.ceil(s[Math.ceil(.99*s.length)-1]),max:Math.ceil(s.at(-1))};
 };
 t.diagnostic('STAGGERED_PROOF '+JSON.stringify({clients:clients.length,initialRooms:rooms.length,newRooms:nextIds.size,mixedFirst,mixedNext,
  synchronizedStates,preTurnoverMs:Math.ceil(preTurnoverMs),waves:waveChecks,joinMs:stat(join),rematchMs:stat(rematch),
  rollRoomMs:stat(roll),terminalRoomMs:stat(terminal),checks,zero}));
});
