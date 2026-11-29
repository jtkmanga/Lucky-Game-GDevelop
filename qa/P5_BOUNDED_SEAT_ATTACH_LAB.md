# P5: bounded same-room queued seat attachment

29 พ.ย. 2026 (Asia/Bangkok). Local prototype only; base `ac871876e45b3885de3ee8f6719e414c5073c5b8`. No deployment, assets or shared state changes.

The hosted three-seat listener had 242–243 ms per bind. Three serial calls account for roughly 0.73 s of bind work in that source path, before feed, retries, readiness or paint; this is not measured savings. This patch overlaps at most two adjacent entries with distinct UID and the same playing room from the exact-generation watch. Other rooms, direct resume, allocation and registration remain serial in this delivery loop. Existing ownership, generation, live socket, cancellation and first-clock readiness checks are unchanged.

## Results

PG17.12 + two packaged listeners: **16/16** same-room playable cases (baseline 8, variant 8). WS join to all states in ms; parenthesized number is seats on the lease owner (value 1 or 3 distinguishes the orientations). Single samples, not hosted or browser timings. Different observed owner counts are not matched comparisons.

| Simulated SQL delay + fixed 900ms Auth | Client socket placement | Serial | Bounded pair |
|---|---|---:|---:|
|80ms|0101|3741.3 (2)|3586.3 (2)|
|80ms|0001|3568.6 (3)|4253.0 (1)|
|80ms|1000|3602.6 (3)|3608.5 (3)|
|80ms|0100|4249.7 (1)|3611.1 (3)|
|220ms|0101|10289.2 (2)|7957.1 (2)|
|220ms|0001|10358.7 (1)|9489.1 (3)|
|220ms|1000|9461.6 (3)|10416.8 (1)|
|220ms|0100|9463.9 (3)|10636.3 (1)|

A targeted race holds one bind before any query and proves the other seat on that listener can actually bind while the first remains paused: baseline fails the overlap observation, variant passes, clock remains unarmed until cancel, zero receipts in cancelled room, one replacement room after requeue. Four existing forming/cancellation/generation regressions passed separately. Earlier full queue suite 5/5.

Mixed 1+3/2+2: 100 sockets / 25 rooms / 100 receipts / 400 matching turn states, peak 10 sampled worker connections (61 samples), 7.447s simulated local burst. Independent soak: 100 sockets / 25 rooms active 61.505s, 125 rolls / 75 real deadline skips / 50 resumes / 800 matching snapshots; same peak 10 connections (339 samples), 0 deadlocks; queue/roll/resume p95 298.16/310.47/11.97ms. Tests do not lift the hosted cap or demonstrate linear scaling. Generated HTML SHA-256 `d63ea39bc1db1796fe3f9cf268886df0f93e7ac122be1068d0c1f754dbe38975` unchanged.

Keep this as an isolated option, not a release artifact. The overlap and invariants are real; single trials, allocator selection and fixture scheduling prevent a universal speed claim. Before proposing rollout, repeat with fixed lease ownership and separately measure final register/attach/clock/send by listener. Regional probe approval is separate; no incremental cloud use for this lab.

## Reproduce
Apply runtime diff only to one disposable checkout, all test-only hunks to both; package via `python3 tools/prepare_railway_secure.py`. Run `qa/p5-hosted-d15/run-local.sh` with `LUCKY_QA_PHASES=1 LUCKY_QA_PHASE_AUTH=900 LUCKY_QA_PHASE_RX=<80|220> LUCKY_QA_TEST_SIDES=<0101|0001|1000|0100>`. Existing test runners require PostgreSQL 17, loopback and their usual environment/pg dependencies. To run just the new held-bind test or mixed workload add Node `--test-name-pattern='two queued attachments overlap'` or `--test-name-pattern='100 fresh sockets'` to the respective native runners. For the unchanged 100-socket soak use `qa/p5-soak-d15/run-local.sh`.

```diff
--- a/backend/railway/secure-server.cjs
+++ b/backend/railway/secure-server.cjs
@@ -560,11 +560,11 @@
    const status=await sharedQueue.watch(registered);
    if(status===null)return; // no snapshot; retry without dropping waiters
    const byUid=new Map(status.map(row=>[row.uid,row]));
-   for(const e of batch){
-    if(!queueCurrent(e)||e.cancelling||!e.release)continue;
+   const deliver=async e=>{
+    if(!queueCurrent(e)||e.cancelling||!e.release)return;
     const row=byUid.get(e.uid),roomId=e.assignedRoom??row?.room_id;
     if(row?.room_status==='closed'){
-     dropQueue(e);releaseWaiter(e);send(e.ws,{type:'cancelled'});continue;
+     dropQueue(e);releaseWaiter(e);send(e.ws,{type:'cancelled'});return;
     }
     if(roomId){
      try{
@@ -581,6 +581,16 @@
      // that generation snapshot has no row, not evidence of expiration.
      dropQueue(e);releaseWaiter(e);e.ws.close(4000,'queue session replaced or expired');
     }
+   };
+   // At most two adjacent, verified assigned seats in the same room.
+   // No parallel registrations, room allocation, resume binds or other rooms.
+   const assigned=e=>queueCurrent(e)&&!e.cancelling&&e.release&&!e.assignedRoom&&
+     byUid.get(e.uid)?.room_status==='playing'&&byUid.get(e.uid).room_id;
+   for(let i=0;i<batch.length;i++){
+    const a=batch[i],b=batch[i+1],roomId=assigned(a);
+    if(roomId&&b&&b.uid!==a.uid&&assigned(b)===roomId){
+     await Promise.all([deliver(a),deliver(b)]);i++;
+    }else await deliver(a);
    }
    if(Date.now()>=queuePruneAt){queuePruneAt=Date.now()+3000;await sharedQueue.prune();}
   }catch(e){
--- a/qa/p5-hosted-d15/hosted.test.cjs
+++ b/qa/p5-hosted-d15/hosted.test.cjs
@@ -228,9 +228,9 @@
  const {a,b,connect,pool,cfg}=await fixture(t);
  const workers=[a,b];await Promise.all(workers.map(w=>w.phase('phase-arm')));
  const ordered=process.env.LUCKY_QA_PHASE_ORDER==='ordered';
- const samples=[];
+ const sides=(process.env.LUCKY_QA_TEST_SIDES||'0101').split('').map(Number);const samples=[];
  async function enter(i){
-  const openAt=performance.now(),c=await connect(workers[i%2],i);
+  const openAt=performance.now(),c=await connect(workers[sides[i]],i);
   const sent=performance.now();c.join();samples[i]={c,openAt,sent};
   if(ordered&&i<3)await c.wait(x=>x.type==='waiting',12000);
  }
@@ -250,8 +250,10 @@
  assert.deepEqual(states.map(x=>x.seat).sort(),[0,1,2,3]);
  assert.ok(states.every(x=>x.event.type==='start'&&x.revision===0&&x.deadline>0));
  assert.equal(new Set(states.map(x=>x.deadline)).size,1);
- assert.deepEqual(states.map((x,i)=>x.qaListener===states[i%2].qaListener),[true,true,true,true]);
- assert.notEqual(states[0].qaListener,states[1].qaListener);
+ const actualOwner=(await pool.query('SELECT lease_owner::text FROM game.rooms WHERE room_id=$1',[cfg.roomId])).rows[0].lease_owner.slice(0,12);
+ const owners=states.filter(s=>s.qaListener===actualOwner).length;
+ assert.equal(new Set(states.map(s=>s.qaListener)).size,2);
+ assert.ok(states.every((s,i)=>states.every((v,j)=>(s.qaListener===v.qaListener)===(sides[i]===sides[j]))));
  assert.equal((await pool.query('SELECT count(*)::int n FROM game.rooms WHERE room_id=$1',[cfg.roomId])).rows[0].n,1);
  assert.equal((await pool.query('SELECT count(*)::int n FROM game.score_events')).rows[0].n,0);
  const latest=Math.max(...samples.map(x=>x.sent));
@@ -290,7 +292,7 @@
   assert.ok(observed.player[0]>=Number(process.env.LUCKY_QA_PHASE_RX||0)-10);
   t.diagnostic('JOIN_PHASE_TELEMETRY '+JSON.stringify(observed));
  }
- t.diagnostic(JSON.stringify({order:ordered?'staggered':'burst',rx:Number(process.env.LUCKY_QA_PHASE_RX||0),
+ t.diagnostic(JSON.stringify({sides,owners,order:ordered?'staggered':'burst',rx:Number(process.env.LUCKY_QA_PHASE_RX||0),
   auth:Number(process.env.LUCKY_QA_PHASE_AUTH||0),fourthToAll:rounded(end-latest),
   firstToAll:rounded(end-Math.min(...samples.map(x=>x.sent))),perClient,phases}));
 });
--- a/qa/p5-start-recovery-d15/preload.cjs
+++ b/qa/p5-start-recovery-d15/preload.cjs
@@ -70,7 +70,7 @@
   if(holdBinding&&typeof sql==='string'&&sql.includes('INSERT INTO qa_roll_relay.connections')){
    holdBinding=false;
    const run=()=>query.call(this,sql,...args);
-   process.send({op:'qa-binding-held'});
+   process.send({op:'qa-binding-held',heldUid:args[0][1]});
    const callback=args.at(-1);
    if(typeof callback==='function'){resumeBinding=run;return;}
    return new Promise((resolve,reject)=>{resumeBinding=()=>Promise.resolve(run()).then(resolve,reject);});
--- a/qa/p5-start-recovery-d15/crash.test.cjs
+++ b/qa/p5-start-recovery-d15/crash.test.cjs
@@ -432,3 +432,53 @@
  assert.equal((await f.rows())[0].deadline_ms,String(deadline));
  assert.ok([...clients,fourth].every(c=>!c.msgs.some(m=>m.type==='cancelled')));
 });
+
+test('two queued attachments overlap; held seat cancels without arming clock',
+ {timeout:19000},async t=>{
+ const offset=1880;
+ const {pool,connect,worker}=await fixture(t,{size:4,offset});
+ const a=await worker(),b=await worker();
+ await b.command('qa-hold-binding');
+ const paused=b.event('qa-binding-held');
+ void paused.catch(()=>{});
+ const players=[];
+ for(let i=0;i<4;i++){
+  const c=await connect(i<2?b:a,i);players.push(c);c.join();
+  await c.wait(m=>m.type==='waiting');
+ }
+ const {heldUid}=await paused;
+ assert.ok([uid(offset),uid(offset+1)].includes(heldUid));
+ const heldIndex=heldUid===uid(offset)?0:1;
+ const otherUid=uid(offset+1-heldIndex);
+ const readRooms=async()=> (await pool.query(`SELECT room_id,status,revision::int,deadline_ms,lease_owner
+  FROM game.rooms WHERE seats @> jsonb_build_array(jsonb_build_object('uid',$1::text))
+  ORDER BY created_at`,[uid(offset)])).rows;
+ const [old]=await readRooms();
+ assert.equal(old.status,'playing');assert.equal(old.deadline_ms,null);
+ assert.equal((await pool.query('SELECT count(*)::int n FROM qa_roll_relay.connections WHERE room_id=$1 AND uid=$2',
+  [old.room_id,heldUid])).rows[0].n,0);
+ for(let n=0;n<30;n++){
+  if((await pool.query('SELECT 1 FROM qa_roll_relay.connections WHERE room_id=$1 AND uid=$2',[old.room_id,otherUid])).rowCount===1)break;
+  await delay(25);
+  assert.ok(n<29,'same-listener peer must bind while first remains held');
+ }
+ assert.equal((await readRooms())[0].deadline_ms,null);
+ const begun=Date.now();
+ players[heldIndex].send({type:'cancel'});
+ await players[heldIndex].wait(m=>m.type==='cancelled',1700);
+ const resultMs=Date.now()-begun;
+ await b.command('qa-release-binding');
+ await Promise.all(players.map(c=>c.wait(m=>m.type==='cancelled',4000)));
+ assert.ok(players.every(c=>!c.msgs.some(m=>m.type==='state')));
+ const [closed]=await readRooms();
+ assert.deepEqual(closed,{room_id:old.room_id,status:'closed',revision:0,deadline_ms:null,lease_owner:null});
+ assert.equal((await pool.query('SELECT count(*)::int n FROM game.turn_receipts WHERE room_id=$1',[old.room_id])).rows[0].n,0);
+ await delay(140);
+ for(const c of players)c.join();
+ const restarted=await Promise.all(players.map(c=>c.wait(m=>m.type==='state',5500)));
+ assert.notEqual(restarted[0].roomId,old.room_id);
+ assert.ok(restarted.every(m=>m.roomId===restarted[0].roomId));
+ assert.equal(new Set(restarted.map(m=>m.seat)).size,4);
+ assert.deepEqual((await readRooms()).map(r=>r.status),['closed','playing']);
+ t.diagnostic('explicit cancel acknowledged in '+resultMs+'ms while bind held; zero receipts; exactly one replacement room');
+});
--- a/qa/p5-queue-int-d15/sync.test.cjs
+++ b/qa/p5-queue-int-d15/sync.test.cjs
@@ -118,13 +118,21 @@
 
 test('100 fresh sockets on two servers share 25 rooms and all actors roll', {timeout:32000},async t=>{
  const {a,b,pool,connect}=await fixture(t,{size:100,offset:100});
- const groups=[],src=process.hrtime.bigint();
+ const groups=[],src=process.hrtime.bigint(),poolSamples=[];
+ let checking=false;
+ const sample=setInterval(async()=>{
+  if(checking)return;
+  checking=true;
+  try{poolSamples.push((await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename='lucky_game_server_login'")).rows[0].n);}
+  catch{}finally{checking=false;}
+ },120);
+ t.after(()=>clearInterval(sample));
  for(let g=0;g<25;g++){
   const sockets=[];
   // Sequential group admission gives each assertion a deterministic FIFO
   // roster, but every group joins the actual common queue from both sides.
   for(let i=0;i<4;i++){
-   const c=await connect((g+i)%2?a:b,4*g+i);sockets.push(c);c.join();
+   const c=await connect((g%3===0 ? i===3 : g%3===1 ? i!==3 : i%2===1)?a:b,4*g+i);sockets.push(c);c.join();
    if(i<3)await c.wait(x=>x.type==='waiting');
   }
   const start=await Promise.all(sockets.map(c=>c.wait(x=>x.event?.type==='start',4500)
@@ -155,6 +163,8 @@
  assert.deepEqual(unique.rows,[{n:100,u:100,r:25}]);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM qa_durable_match.waiting')).rows[0].n,0);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM qa_roll_relay.commands')).rows[0].n,0);
+ clearInterval(sample); assert.ok(poolSamples.length>=10); assert.ok(Math.max(...poolSamples)<=10);
+ t.diagnostic('peak total worker connections '+Math.max(...poolSamples)+'; '+poolSamples.length+' samples; mixed per-room routing');
  t.diagnostic('fresh 100 simultaneous connections / 25 shared rooms / 100 roll receipts / 400 turn snapshots; local burst '+Math.round(Number(process.hrtime.bigint()-src)/1e6)+'ms');
 });
```
