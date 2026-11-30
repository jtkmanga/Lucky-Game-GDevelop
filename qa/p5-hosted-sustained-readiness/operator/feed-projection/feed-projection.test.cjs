'use strict';
const assert=require('node:assert/strict'), {test}=require('node:test'), {Client}=require('pg');
const {randomUUID,randomBytes}=require('node:crypto'), {performance}=require('node:perf_hooks');
const path=require('node:path');
const root=path.resolve(process.env.LUCKY_REHEARSAL_RUNTIME);
const baseline=path.resolve(process.env.LUCKY_REHEARSAL_BASE);
const {render}=require('../catalog/render-catalog.cjs');
const {run,role}=require(path.join(root,'compiled-run.json'));
const rules=require(path.join(root,'backend/railway/multi-board-rules.cjs'));
const reader=(dir)=>require(path.join(dir,'backend/railway/remote-room-feed.cjs')).makeRoomFeedReader;
const url=new URL(process.env.LUCKY_CATALOG_OPERATOR_URL);
assert.equal(url.hostname,'127.0.0.1');assert.equal(url.pathname,'/lucky_catalog_qa');
assert.equal(url.username,'lucky_catalog_operator');
const types={getTypeParser:()=>source=>source};
const bytes=rows=>rows.reduce((n,r)=>n+7+Object.values(r).reduce((m,v)=>m+4+Buffer.byteLength(v??''),0),0);
const p95=xs=>+xs.toSorted((a,b)=>a-b)[Math.ceil(xs.length*.95)-1].toFixed(3);
test('pinned QA feed projection on scoped PostgreSQL 17', {timeout:30000}, async t=>{
 const op=new Client({connectionString:url.href});await op.connect();t.after(()=>op.end());
 const roster=Array.from({length:100},()=>randomUUID()), owner=randomUUID();
 await op.query(render({run,ref:'tpwmcozkzlvolehozzri',db:'lucky_catalog_qa',uids:roster},'prepare').sql);
 const pass=randomBytes(20).toString('hex');
 await op.query("ALTER ROLE "+role+" LOGIN PASSWORD '"+pass+"'");
 const dsn=new URL(url.href);dsn.username=role;dsn.password=pass;
 const writer=new Client({connectionString:dsn.href});await writer.connect();t.after(()=>writer.end());
 assert.equal((await writer.query('SELECT current_user AS usr')).rows[0].usr,role);
 const adapter={query:(text,values)=>writer.query({text,values,types})};
 const full=reader(baseline)(adapter,{recover:true}), thin=reader(root)(adapter,{recover:true});
 const groups=[];
 for(let i=0;i<25;i++){
  const roomId=randomUUID(), seats=roster.slice(i*4,i*4+4).map(uid=>({uid}));
  const state=rules.create(['alpha','bravo','charlie','delta'],'free',()=>0.5,1);
  const revision=[0,20,80][i%3];
  for(let j=0;j<revision;j++)rules.timeout(state);
  await writer.query("INSERT INTO lg_p5p_game.rooms(room_id,mode,seats,game_state,deadline_ms,revision,status,lease_owner,lease_epoch,lease_until) VALUES($1,'free',$2,$3,$4,$5,'playing',$6,1,clock_timestamp()+interval '4 minutes')",[roomId,JSON.stringify(seats),state,Date.now()+120000,revision,owner]);
  if(revision)await writer.query("INSERT INTO lg_p5p_game.turn_receipts(room_id,revision,previous_revision,lease_epoch,event_type,actor_index,outcome,game_state,award_events) VALUES($1,$2,$2::bigint-1,1,'timeout',3,$3,$4,'[]')",[roomId,revision,{type:'timeout',event:state.events.at(-1)},state]);
  groups.push({roomId,seats,revision});
 }
 const sort=rows=>rows.toSorted((a,b)=>a.subscriber_uid.localeCompare(b.subscriber_uid));
 const nullPayload=r=>({...r,game_state:null,outcome:null});
 const stats=[];
 for(const width of [1,2])for(const freshEvery of [0,10,4,1]){
  const rows=groups.flatMap(g=>g.seats.slice(0,width).map(({uid})=>({roomId:g.roomId,uid,recover:true,deliveredRevision:String(g.revision)})))
   .map((x,i)=>freshEvery&&i%freshEvery===0?{...x,deliveredRevision:null}:x);
  const fresh=new Set(rows.filter(x=>x.deliveredRevision===null).map(x=>x.uid));
  const a=sort(await full.batch(rows)),b=sort(await thin.batch(rows));
  assert.equal(a.length,rows.length); assert.deepEqual(b,a.map(r=>fresh.has(r.subscriber_uid)?r:nullPayload(r)));
  const timings=[[],[]];
  for(let i=0;i<24;i++)for(const k of [i%2,(i+1)%2]){
   const start=performance.now();
   const result=await [full,thin][k].batch(rows);
   if(i>=4)timings[k].push(performance.now()-start);
   assert.equal(result.length,rows.length);
  }
  stats.push({rows:rows.length,fresh:fresh.size,dataRow:[bytes(a),bytes(b)],localP95Ms:timings.map(p95)});
 }
 const initial=groups[0], old=groups[1];
 const entry=g=>({roomId:g.roomId,uid:g.seats[0].uid,recover:true,deliveredRevision:String(g.revision)});
 assert.deepEqual(await thin.batch([{...entry(initial),uid:old.seats[0].uid}]),[]);
 assert.deepEqual(await thin.batch([{...entry(old),deliveredRevision:'1'}]),await full.batch([entry(old)]));
 await writer.query("UPDATE lg_p5p_game.rooms SET lease_epoch=2,lease_until=clock_timestamp()-interval '1 second' WHERE room_id=$1",[initial.roomId]);
 const epoch=(await thin.batch([entry(initial)]))[0];
 assert.equal(epoch.lease_epoch,'2');assert.equal(epoch.recoverable,'t');assert.equal(epoch.game_state,null);
 assert.deepEqual(await thin.batch([{...entry(initial),recover:false}]),[]);
 await writer.query("UPDATE lg_p5p_game.rooms SET lease_until=clock_timestamp()+interval '2 minutes' WHERE room_id=$1",[initial.roomId]);
 const first={...entry(initial),deliveredRevision:null,forming:true};
 assert.deepEqual(await thin.batch([first]),await full.batch([first]));
 assert.ok((await thin.batch([first]))[0].game_state);
 // Cutoff-specific predicate should exclude a row even for an otherwise authorized member.
 await writer.query("UPDATE lg_p5p_game.rooms SET game_state=game_state||'{\"_free4CutoffV1\":true}'::jsonb WHERE room_id=$1",[initial.roomId]);
 assert.deepEqual(await thin.batch([first]),[]);
 const terminal=groups[2], rev=terminal.revision+1;
 const saved=(await writer.query('SELECT game_state FROM lg_p5p_game.rooms WHERE room_id=$1',[terminal.roomId])).rows[0].game_state;
 saved.players[saved.current].pos=99;
 const actor=saved.current;
 rules.turn(saved,6,()=>0.5);
 assert.equal(saved.over,true);
 await writer.query("INSERT INTO lg_p5p_game.turn_receipts(room_id,revision,previous_revision,lease_epoch,event_type,actor_index,roll,outcome,game_state,award_events) VALUES($1,$2,$2::bigint-1,1,'roll',$3,6,$4,$5,'[]')",[terminal.roomId,rev,actor,{type:'win'},saved]);
 await writer.query("UPDATE lg_p5p_game.rooms SET game_state=$2,revision=$3,status='finished',deadline_ms=NULL,updated_at=clock_timestamp() WHERE room_id=$1",[terminal.roomId,saved,rev]);
 const finish=(await thin.batch([entry(terminal)]))[0];
 assert.equal(finish.status,'finished');
 assert.equal(JSON.parse(finish.game_state).over,true);
 assert.equal(JSON.parse(finish.outcome).type,'win');
 t.diagnostic('SCOPED_EGRESS '+JSON.stringify(stats));
});

