# P5 Free4: unchanged feed projection lab (local only)

29 พ.ย. 2026 (Asia/Bangkok). **Evidence and reproduction only; do not deploy.** Base app `ac871876e45b3885de3ee8f6719e414c5073c5b8` is unchanged. It remains the pending one-room diagnostic pilot.

## Result

Two-file local variant: SQL still checks membership and returns revision, deadline, lease epoch, status and recovery flags. It omits the two large JSON values only when the observer has already sent a state at the same or newer revision. The cursor is server-owned: an initial lookup or a forming socket that has not sent a playable state uses NULL. Gameplay rules, receipt persistence, RLS, cadence, and v12 client message schema are unchanged.

PostgreSQL 17.12 loopback comparison, 25 map-1 rooms with 100 synthetic seats, exactly 50 subscription rows per query (two per room), cyclic fixtures age 0/20/80 simulated skips. Exact original feed SQL versus only the new projection, using the existing restricted runtime role on SELECT. Forty paired measured executions per mix after five warm-ups, alternating order.

| Mix | JSON bytes per batch, base → variant | PostgreSQL text DataRow bytes, base → variant | Client query p95 ms, base → variant |
| --- | ---: | ---: | ---: |
| All 50 unchanged | 235,282 → 0 | 243,320 → 8,038 (−96.7%) | 3.873 → 1.407 |
| 5 of 50 require first state | 235,282 → 25,938 | 243,320 → 33,976 (−86.0%) | 2.910 → 1.520 |

DataRow sizes are calculated from observed PostgreSQL text values plus the DataRow structure only (7-byte row header, 4-byte field-length prefix per column, UTF-8 value length); excludes other protocol messages, request bytes, TLS, pooler behavior and metering. Local latency includes client parsing/sorting and is not representative of WAN. This does not predict price, broad sustained usage, or hosted CCU. With Supavisor the future hosted metric is [Shared Pooler Egress](https://supabase.com/docs/guides/platform/manage-your-usage/egress#shared-pooler-egress).

- SQL checks passed: fresh and missed-revision projections carry full snapshots; unchanged retains metadata; nonmember excluded; rev0 can still return the first playable snapshot when the deadline is armed; same-revision epoch refresh has no snapshot; expired lease recovery metadata survives; newer finished state carries full snapshot and win receipt.
- Packaged local variant passed 2/2 focused hosted-profile tests (run separately: first playable state; two-listener 2+2, 4 rolls and writer cutoff/cleanup). Three targeted WebSocket recovery regressions passed: same-revision epoch takeover, natural expiry/takeover, and optional forming-probe failure. No unselected recovery tests counted.
- 100-socket local soak passed (1/1): 25 rooms, 61.510s active, 125 rolls, 75 real deadline skips, 50 resumes, 800 matching snapshots, peak 10 worker connections, zero deadlocks. Queue/roll/resume p95 = 296.15/333.86/14.03ms; feed p95 2.61ms (680 queries). This soak uses actual WebSockets; the mixed-age byte benchmark is separate. No causal claim from comparison to differently timed historical soaks.
- Built v12 index SHA-256 remains `d63ea39bc1db1796fe3f9cf268886df0f93e7ac122be1068d0c1f754dbe38975`. No hosted traffic, deployment, Codespace, or incremental cloud-test cost. No change to 55% launch readiness.

Before any larger hosted ramp, review the variant on a separate integration branch and validate actual pooler egress, workload age mix, and gameplay under approved Staging limits. Do not substitute this variant for the pinned pilot. Poll cadence and query counts remain largely unchanged, so this does not eliminate database polling load.

## Reproduce

Use only a disposable local checkout of the pinned base and an installed PostgreSQL 17 plus Node and repository runtime dependencies. Save the diff below as `room-feed.patch` and apply with `git apply room-feed.patch` to a separate copy for runtime tests. Rebuild with `python3 tools/prepare_railway_secure.py`. Run `qa/p5-hosted-d15/run-local.sh` twice with `LUCKY_QA_PHASES=0` and `1`, `qa/p5-soak-d15/run-local.sh`, and the existing recovery runner with Node test names matching `same-socket takeover|forming feed boost`. Each starts its own loopback-only DB; set distinct ports if parallel. For the SQL comparison, save the benchmark files below in one folder and run `SOURCE_ROOT=/path/to/unmodified-base PGBIN=/path/to/pg17/bin NODE_PATH=/path/to/runtime/node_modules bash run.sh`. It creates and removes its own loopback cluster with no external credentials.

### Runtime diff
```diff
--- a/backend/railway/remote-room-feed.cjs
+++ b/backend/railway/remote-room-feed.cjs
@@ -11,9 +11,12 @@
   // ordinary joins never receive expired game state.
   const r=await pool.query(`SELECT q.uid AS subscriber_uid,r.room_id,
      ${recover?"(q.recover AND r.status='playing' AND (r.lease_until IS NULL OR r.lease_until<=statement_timestamp()))":"false"} AS recoverable,
-     r.revision::text,r.lease_epoch::text,r.game_state,r.deadline_ms,r.status,
-     (s.n-1)::int AS seat,t.event_type,t.actor_index,t.roll,t.outcome
-    FROM unnest($1::uuid[],$2::uuid[],$3::boolean[],$4::boolean[]) q(room_id,uid,forming,recover)
+     r.revision::text,r.lease_epoch::text,
+     CASE WHEN q.delivered IS NULL OR r.revision>q.delivered THEN r.game_state END AS game_state,
+     r.deadline_ms,r.status,
+     (s.n-1)::int AS seat,t.event_type,t.actor_index,t.roll,
+     CASE WHEN q.delivered IS NULL OR r.revision>q.delivered THEN t.outcome END AS outcome
+    FROM unnest($1::uuid[],$2::uuid[],$3::boolean[],$4::boolean[],$5::bigint[]) q(room_id,uid,forming,recover,delivered)
     JOIN game.rooms r USING(room_id)
     CROSS JOIN LATERAL jsonb_array_elements(r.seats) WITH ORDINALITY s(seat,n)
     LEFT JOIN game.turn_receipts t ON t.room_id=r.room_id AND t.revision=r.revision
@@ -23,7 +26,8 @@
        ${recover?"(q.recover AND r.status='playing' AND (r.lease_until IS NULL OR r.lease_until<=statement_timestamp())) OR":""}
        (q.forming AND r.status='closed' AND r.revision=0 AND r.deadline_ms IS NULL) OR
        (r.status='finished' AND t.event_type='roll' AND r.updated_at>clock_timestamp()-interval '30 seconds'))`,[
-    entries.map(x=>x.roomId),entries.map(x=>x.uid),entries.map(x=>x.forming===true),entries.map(x=>x.recover===true)
+    entries.map(x=>x.roomId),entries.map(x=>x.uid),entries.map(x=>x.forming===true),entries.map(x=>x.recover===true),
+    entries.map(x=>x.deliveredRevision??null)
   ]);
   return r.rows;
  }
--- a/backend/railway/secure-server.cjs
+++ b/backend/railway/secure-server.cjs
@@ -344,8 +344,8 @@
  if(!batch.length)return scheduleObservation();
  observeBusy=true;nextFormingProbe=now+FORMING_PROBE_MS;
  try{
-  const rows=await store.readRemoteRoomFeed.batch(batch.map(({uid,roomId,forming})=>({
-   uid,roomId,forming,recover:regular&&Boolean(sharedQueue)
+  const rows=await store.readRemoteRoomFeed.batch(batch.map(({uid,roomId,forming,deliveredRevision})=>({
+   uid,roomId,forming,deliveredRevision:deliveredRevision(),recover:regular&&Boolean(sharedQueue)
   })));
   const byUid=new Map(),ambiguous=new Set();
   for(const row of rows){
@@ -422,6 +422,8 @@
  };
  const entry={ws,uid,roomId,forming:Boolean(sharedQueue&&initial.revision==='0'&&initial.deadline_ms===null),
   probeFrom:Infinity,probeUntil:0,stop,fail,deliver,current,recoveryFailures:0,
+  // This cursor comes from a sent packet, never from a player or a forming snapshot.
+  deliveredRevision:()=>revision<0n?null:String(revision),
   roll:()=>requestRelayRoll(ws,String(epoch),String(revision))};
  if(store.rollMailbox&& !await bindRollSocket(ws,uid,roomId,()=>!shuttingDown&&stillCurrent(),generation))return false;
  if(ws.readyState!==WebSocket.OPEN||shuttingDown||!stillCurrent())return false;
```

### projection.cjs
```javascript
'use strict';
// Offline only. SOURCE_ROOT must be exact ac871876; use a freshly initialized disposable DB.
const assert = require('node:assert/strict');
const {resolve} = require('node:path');
const {performance} = require('node:perf_hooks');
const {Pool} = require('pg');
const root = resolve(process.env.SOURCE_ROOT);
const {makeRoomFeedReader} = require(resolve(root,'backend/railway/remote-room-feed.cjs'));
const rules = require(resolve(root,'backend/railway/multi-board-rules.cjs'));
const url = new URL(process.env.LUCKY_QA_DATABASE_URL);
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.pathname,'/lucky_feed_projection_qa');
const pool = new Pool({connectionString:url.href,max:1,statement_timeout:4000});
const id = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const textTypes = {getTypeParser: () => source => source};
const jsonBytes = rows => rows.reduce((n,r)=>n+Buffer.byteLength(r.game_state??'')+Buffer.byteLength(r.outcome??''),0);
const rowBytes = rows => rows.reduce((n,r)=> n+7+Object.values(r).reduce((m,v)=>m+4+Buffer.byteLength(v??''),0),0);
const sort = rows => rows.sort((a,b)=>a.subscriber_uid.localeCompare(b.subscriber_uid));
async function main(){
 const c=await pool.connect();
 try{
 assert.equal((await c.query("SELECT to_regclass('game.rooms') IS NOT NULL AS ok")).rows[0].ok,true);
 assert.equal((await c.query("SELECT count(*)::int n FROM game.rooms")).rows[0].n,0);
 await c.query('BEGIN');
 const groups=[];
 for(let i=0;i<25;i++){
  const players = ['ก','ข','ค','ง'];
  const game=rules.create(players,'free',()=>0.5,1);
  const revision=[0,20,80][i%3];
  for(let k=0;k<revision;k++)rules.timeout(game);
  const roomId=id(i+1);
  const seats=players.map((_,j)=>({uid:id(100+i*4+j)}));
  await c.query(`INSERT INTO game.rooms(room_id,mode,seats,game_state,deadline_ms,revision,status,lease_owner,lease_epoch,lease_until)
    VALUES($1,'free',$2,$3,$4,$5,'playing',$6,1,clock_timestamp()+interval '2 minutes')`,
    [roomId,JSON.stringify(seats),game,Date.now()+120000,revision,id(222)]);
  if(revision) await c.query(`INSERT INTO game.turn_receipts(room_id, revision,previous_revision,lease_epoch,event_type,actor_index,outcome,game_state,award_events)
    VALUES($1,$2,$3,1,'timeout',3,$4,$5,'[]')`,[roomId,revision,revision-1,{kind:'timeout',event:game.events.at(-1)},game]);
  groups.push({roomId,seats,revision});
 }
 // Use the existing runtime role and RLS on all measured SELECTs.
 await c.query('SET LOCAL ROLE lucky_game_runtime');
 const entries=groups.flatMap(({roomId,seats,revision})=>seats.slice(0,2).map(({uid})=>({roomId,uid,recover:true,revision:String(revision)})));
 const projected = q => {
  const replacements=[
   ['r.lease_epoch::text,r.game_state,r.deadline_ms','r.lease_epoch::text,CASE WHEN q.delivered IS NULL OR r.revision>q.delivered THEN r.game_state END AS game_state,r.deadline_ms'],
   ['t.roll,t.outcome','t.roll,CASE WHEN q.delivered IS NULL OR r.revision>q.delivered THEN t.outcome END AS outcome'],
   ['$4::boolean[]) q(room_id,uid,forming,recover)','$4::boolean[],$5::bigint[]) q(room_id,uid,forming,recover,delivered)']
  ];
  for(const [from,to] of replacements){assert.equal(q.split(from).length,2,from);q=q.replace(from,to);}
  return q;
 };
 const cmp = async (e,variant) => {
  const reader=makeRoomFeedReader({query:(sql,values)=>c.query({text:variant?projected(sql):sql,
   values:variant?[...values,e.map(x=>x.revision??null)]:values,types:textTypes})},{recover:true});
  return sort(await reader.batch(e));
 };
 const pair=async e=>[await cmp(e,false),await cmp(e,true)];
 const omitted=(r)=>({...r,game_state:null,outcome:null});
 const [full,thin]=await pair(entries);
 assert.equal(full.length,50);assert.deepEqual(thin,full.map(omitted));
 const mixed=entries.map((e,i)=>i%10===0 ? {...e, revision:null}:e);
 const [normal,mixedRows]=await pair(mixed);
 const fresh=new Set(mixed.filter(e=>e.revision===null).map(e=>e.uid));
 assert.deepEqual(mixedRows,normal.map(r=>fresh.has(r.subscriber_uid)?r:omitted(r)));
 assert.equal(mixedRows.filter(r=>r.game_state!==null).length,5);
 const gaps=entries.filter(e=>Number(e.revision)>=20).slice(0,4).map(e=>({...e,revision:'1'}));
 const [gA,gB]=await pair(gaps);assert.equal(gA.length,4);assert.deepEqual(gA,gB);
 assert.deepEqual(await cmp([{...entries[0],uid:id(991)}],true),[]);
 const stats={};
 for(const [name,es] of [['unchanged',entries],['fiveFresh',mixed]]){
  const durations=[[],[]];
  for(let n=0;n<45;n++) for(const variant of [n%2,(n+1)%2]){
   const start=performance.now();const rows=await cmp(es,variant);
   if(n>=5)durations[variant].push(performance.now()-start);
   assert.equal(rows.length,50);
  }
  const [base,result]=await pair(es);
  function pct(v,p){return +v.sort((a,b)=>a-b)[Math.ceil(p*v.length)-1].toFixed(3);}
  stats[name]={rows:base.length,measurementsPerVariant:40,
   jsonBytes:[jsonBytes(base),jsonBytes(result)],dataRowBytes:[rowBytes(base),rowBytes(result)],
   p50ms:durations.map(v=>pct(v,.5)),p95ms:durations.map(v=>pct(v,.95))};
 }
 // The unmodified predicates still control forming/lease/terminal rows.
 await c.query('RESET ROLE');
 await c.query("UPDATE game.rooms SET deadline_ms=NULL,lease_epoch=2 WHERE room_id=$1",[groups[0].roomId]);
 await c.query('SET LOCAL ROLE lucky_game_runtime');
 const e0={...entries[0],revision:null,forming:true};
 assert.equal((await cmp([e0],true))[0].deadline_ms,null); // not yet delivered to UI
 await c.query('RESET ROLE');
 await c.query('UPDATE game.rooms SET deadline_ms=$2 WHERE room_id=$1',[groups[0].roomId,Date.now()+120000]);
 await c.query('SET LOCAL ROLE lucky_game_runtime');
 const [formingA,formingB]=await pair([e0]);assert.deepEqual(formingB,formingA);
 assert.ok(formingB[0].deadline_ms&&formingB[0].game_state);
 const epoch=await cmp([entries[0]],true);assert.equal(epoch[0].lease_epoch,'2');assert.equal(epoch[0].game_state,null);
 await c.query('RESET ROLE');
 await c.query("UPDATE game.rooms SET lease_until=clock_timestamp()-interval '1 second' WHERE room_id=$1",[groups[0].roomId]);
 const final=groups[1];
 const game=(await c.query("SELECT game_state FROM game.rooms WHERE room_id=$1",[final.roomId])).rows[0].game_state;
 const actor=game.current;
 game.players[actor].pos=99;
 const outcome=rules.turn(game,6,()=>0.5);
 assert.equal(game.over,true);
 await c.query("UPDATE game.rooms SET status='finished',revision=$2,game_state=$3,updated_at=clock_timestamp() WHERE room_id=$1",[final.roomId,final.revision+1,game]);
 await c.query(`INSERT INTO game.turn_receipts(room_id, revision,previous_revision,lease_epoch,event_type,actor_index,roll,outcome,game_state,award_events)
    VALUES($1,$2,$3,1,'roll',$4,6,$5,$6,'[]')`,[final.roomId,final.revision+1,final.revision,actor,outcome,game]);
 await c.query('SET LOCAL ROLE lucky_game_runtime');
 assert.equal((await cmp([entries[0]],true))[0].recoverable,'t');
 assert.deepEqual(await cmp([{...entries[0],recover:false}],true),[]);
 const [endA,endB]=await pair([entries[2]]);assert.deepEqual(endB,endA);
 assert.equal(endB[0].status,'finished');assert.equal(endB[0].event_type,'roll');assert.ok(endB[0].game_state);
 console.log(JSON.stringify({rooms:25,seatFixtures:100,subscriptionRows:50,stats}));
 } finally{await c.query('ROLLBACK').finally(()=>c.release());}
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>pool.end());
```

### run.sh
```bash
#!/usr/bin/env bash
set -euo pipefail
: "${PGBIN:?PostgreSQL 17 bin directory}" "${SOURCE_ROOT:?exact candidate root}"
port="${LUCKY_QA_PORT:-55491}"
scratch="$(mktemp -d)"
stop(){ "$PGBIN/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null 2>&1 || true; rm -rf "$scratch"; }
trap stop EXIT
password="$(node -p "require('node:crypto').randomBytes(20).toString('hex')")"
printf '%s\n' "$password" >"$scratch/password"
"$PGBIN/initdb" -D "$scratch/db" --no-locale --encoding=UTF8 --auth=scram-sha-256 --pwfile="$scratch/password" -U lucky_queue_lab >/dev/null
"$PGBIN/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-p $port -h 127.0.0.1 -k ''" -w start >/dev/null
export PGPASSWORD="$password"
"$PGBIN/createdb" -h 127.0.0.1 -p "$port" -U lucky_queue_lab lucky_feed_projection_qa
sql="$SOURCE_ROOT/backend/supabase"
"$PGBIN/psql" -Xq -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port" -U lucky_queue_lab -d lucky_feed_projection_qa \
 -f "$SOURCE_ROOT/qa/p5-durable-d15/bootstrap.sql" -f "$sql/001_game_private_schema.sql" -f "$sql/002_room_lease_draft.sql" \
 -f "$sql/003_turn_receipts_draft.sql" -f "$sql/004_railway_runtime_access_PROPOSAL.sql"
export LUCKY_QA_DATABASE_URL="postgresql://lucky_queue_lab:$password@127.0.0.1:$port/lucky_feed_projection_qa"
node "$(dirname "$0")/projection.cjs"
```
