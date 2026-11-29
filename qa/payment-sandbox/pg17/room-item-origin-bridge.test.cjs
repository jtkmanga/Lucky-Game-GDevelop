'use strict';
// Test only. No route, remote DSN, provider, or live game changes.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash,randomBytes,randomInt}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {createRequire}=require('node:module'),{compileFunction}=require('node:vm');
const {Client}=require('pg');
const pins=require('./room-item-source-pins.json');

const db='lucky_qa_item_ledger', bootstrap='fixture_operator';
const reader='lab_room_origin_reader', buyer='lab_verified_fixture', gameRole='lucky_game_server_login';
const uuid=n=>'f1000000-0000-4000-8000-'+String(n).padStart(12,'0');
const seats=[1,2,3,4].map(n=>({uid:uuid(n),verified:true,name:'Fixture '+n}));
const sqlReader=`
BEGIN;
CREATE ROLE ${reader} NOINHERIT NOBYPASSRLS;
SET LOCAL ROLE lab_ledger_owner;
CREATE TABLE lab_ledger.room_fixture_ids (uid uuid PRIMARY KEY, fixture_uid text UNIQUE NOT NULL CHECK (fixture_uid ~ '^lab-uid-[a-z0-9]+$'));
INSERT INTO lab_ledger.room_fixture_ids VALUES ${seats.map((s,i)=>"('"+s.uid+"','lab-uid-"+(i+1)+"')").join(',')};
CREATE FUNCTION lab_ledger.room_fixture_flags(ids uuid[])
RETURNS TABLE(uid uuid, shield boolean, "doubleWin" boolean) LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $batch$
 WITH sampled AS MATERIALIZED (
   SELECT clock_timestamp() AS at
   WHERE session_user = 'lab_room_origin_reader'
     AND current_setting('transaction_read_only') = 'on'
     AND cardinality(ids) IN (2,4)
 ), roster AS (
   SELECT m.uid,m.fixture_uid,r.ord
   FROM unnest(ids) WITH ORDINALITY r(uid,ord) JOIN lab_ledger.room_fixture_ids m USING (uid)
 ), flags AS (
   SELECT r.uid,r.ord,bool_or(g.order_id IS NOT NULL AND o.item='shield') IS TRUE AS shield,
          bool_or(g.order_id IS NOT NULL AND o.item='double_win') IS TRUE AS doubled
   FROM roster r CROSS JOIN sampled s
   LEFT JOIN lab_ledger.orders o ON o.uid=r.fixture_uid AND o.status='paid'
   LEFT JOIN lab_ledger.origins g ON g.order_id=o.id AND g.refund_event IS NULL
        AND g.starts_at<=s.at AND s.at<g.expires_at
   GROUP BY r.uid,r.ord
 )
 SELECT r.uid,coalesce(f.shield,false),coalesce(f.doubled,false)
 FROM roster r CROSS JOIN sampled s LEFT JOIN flags f ON f.ord=r.ord ORDER BY r.ord
$batch$;
REVOKE ALL ON TABLE lab_ledger.room_fixture_ids FROM PUBLIC;
REVOKE ALL ON FUNCTION lab_ledger.room_fixture_flags(uuid[]) FROM PUBLIC;
GRANT USAGE ON SCHEMA lab_ledger TO ${reader};
GRANT EXECUTE ON FUNCTION lab_ledger.room_fixture_flags(uuid[]) TO ${reader};
COMMIT;`;

function blob(buffer){
 return createHash('sha1').update('blob '+buffer.length+'\0').update(buffer).digest('hex');
}

test('committed sandbox item origins become native room checkpoints; refunds only affect new matches', {timeout:45000}, async t=>{
 const checkout=fs.realpathSync(process.env.LUCKY_ORIGIN_GAME_CHECKOUT);
 const bin=fs.realpathSync(process.env.LUCKY_PG17_BIN);
 const files=new Map();
 for(const [name,sha] of Object.entries(pins)){
   const file=path.join(checkout,name), data=fs.readFileSync(file);
   assert.equal(blob(data),sha,name);
   files.set(name,{file,text:data.toString('utf8')});
 }
 const ledger=fs.readFileSync(path.join(__dirname,'ledger.sql'));
 assert.equal(blob(ledger),'f154ff0b058c1f312fd4e27c1f02f351f252af97');
 const app='backend/railway/';
 const {admitMatchItems,restoreMatchItems}=require(files.get(app+'match-item-admission.cjs').file);
 const {planMatchItemEffects}=require(files.get(app+'match-item-effects.cjs').file);
 const gameStore=files.get('backend/supabase/game-store.cjs');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'lg-origin-room-'));
 const port=randomInt(32768,60999),data=path.join(root,'d');
 const passwords=Object.fromEntries([bootstrap,reader,buyer,gameRole].map(x=>[x,randomBytes(24).toString('hex')]));
 const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
 const opts=user=>({host:'127.0.0.1',port,database:db,user,password:passwords[user],ssl:false,
   max:2,connectionTimeoutMillis:1500,statement_timeout:2800,query_timeout:4000});
 let write,read,store;
 function command(binary,argv,input){
   const r=spawnSync(path.join(bin,binary),argv,{input,env,encoding:'utf8',cwd:'/',timeout:12000});
   assert.ifError(r.error);assert.equal(r.status,0,r.stderr);
   assert.doesNotMatch(r.stderr,/\b(?:ERROR|FATAL|PANIC):/);
   return r.stdout;
 }
 function single(sql,target=db){
   return command('postgres',['--single','-D',data,'-j','-c','lucky.disposable_ledger=on',target],
     sql.trim().replace(/\n[ \t]*\n/g,'\n')+'\n\n');
 }
 try{
   assert.match(command('postgres',['--version']),/^postgres \(PostgreSQL\) 17\./);
   command('initdb',['-D',data,'-U',bootstrap,'-A','reject','--no-locale','-E','UTF8']);
   single('CREATE DATABASE '+db,'postgres');
   single("DO $$ BEGIN EXECUTE (SELECT 'CREATE TYPE oid_pad AS ENUM (' || string_agg(quote_literal(n::text), ',') || ')' FROM generate_series(1,3000) n); END $$; DROP TYPE oid_pad;");
   single(ledger.toString('utf8'));
   single(sqlReader);
   single('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);');
   for(const [name,f] of files) if(name.endsWith('.sql')) single(f.text);
   const products={shielda:'shield',shieldb:'shield',double:'double_win'};
   single(`INSERT INTO lab_ledger.orders(id,uid,item,ref,amount,currency) VALUES ${Object.entries(products).map(([id,item])=>
      "('lab-order-"+id+"','lab-uid-1','"+item+"','lab-ref-"+id+"',123,'THB')").join(',')};
     INSERT INTO auth.users VALUES ${seats.map(s=>"('"+s.uid+"')").join(',')};
     INSERT INTO game.players(uid,display_name,name_key) VALUES ${seats.map((s,i)=>"('"+s.uid+"','"+s.name+"','fixture-"+i+"')").join(',')};`);
   single(Object.entries(passwords).map(([role,pw])=>`ALTER ROLE ${role} LOGIN PASSWORD '${pw}';`).join(' '));
   fs.writeFileSync(path.join(data,'pg_hba.conf'),
     `host ${db} ${Object.keys(passwords).join(',')} 127.0.0.1/32 scram-sha-256\nlocal all all reject\n`,{mode:0o600});
   try {
     command('pg_ctl',['-D',data,'-l',path.join(root,'log'),'-w','-t','8','-o',"-h 127.0.0.1 -k '' -p "+port,'start']);
   } catch(error) {if(fs.existsSync(path.join(root,'log')))t.diagnostic(fs.readFileSync(path.join(root,'log'),'utf8'));throw error;}
   write=new Client(opts(buyer));await write.connect();
   read=new Client(opts(reader));await read.connect();
   await assert.rejects(read.query('SELECT * FROM lab_ledger.orders'),{code:'42501'});
   await assert.rejects(read.query('UPDATE lab_ledger.origins SET refund_event=NULL'),{code:'42501'});
   await assert.rejects(read.query('SELECT * FROM lab_ledger.room_fixture_ids'),{code:'42501'});
   await assert.rejects(read.query("SELECT lab_ledger.apply_verified(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)"),{code:'42501'});
   assert.equal((await read.query('SELECT * FROM lab_ledger.room_fixture_flags($1)',[seats.map(s=>s.uid)])).rowCount,0);
   async function writeFact(id,action){
     const r=await write.query('SELECT lab_ledger.apply_verified($1,$2,$3,$4,$5,$6,$7,$8,$9) AS result',[
       'lab-event-'+id+action,'lab-order-'+id,action,'lab-uid-1',products[id],'lab-ref-'+id,123,'THB',action==='refunded'?123:null]);
     assert.equal(r.rows[0].result,action==='refunded'?'refunded':'paid');
   }
   const req=createRequire(gameStore.file), mod={exports:{}};
   // Override only the network constructor for this pinned source. Room INSERT,
   // revision fencing, and checkpoint read all run in the real pg store.
   const local='fixture-loopback-only';
   compileFunction(gameStore.text,['require','module'],{filename:gameStore.file})(name=>
     name==='./pg-tls-config.cjs'?{poolConnectionOptions(dsn){assert.equal(dsn,local);return opts(gameRole);}}:req(name),mod);
   const create=()=>mod.exports.createRailwayStore(local);
   store=create();
   await store.health();
   let reads=0;
   async function rowsFor(ids){
     await read.query('BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY');
     try {
       const r=await read.query('SELECT * FROM lab_ledger.room_fixture_flags($1)',[ids]);
       await read.query('COMMIT'); reads++; return r.rows;
     } catch(e){await read.query('ROLLBACK');throw e;}
   }
   function snapshot(roster,rows){
     const ids=roster.map(s=>s.uid);
     if(new Set(ids).size!==ids.length || rows.length!==ids.length || rows.some((r,i)=>r.uid!==ids[i]))
       throw Error('ORIGIN_ROSTER_MISMATCH');
     return admitMatchItems(roster,rows);
   }
   async function admit(id,want,transform=x=>x,roster=seats){
     const rows=await rowsFor(roster.map(s=>s.uid));
     const game={over:false,current:0,players:roster.map(s=>({name:s.name,pos:0,score:0})),
       matchItems:snapshot(roster,transform(rows))};
     assert.deepEqual(game.matchItems.players,[want,...roster.slice(1).map(()=>({shieldRemaining:0,winMultiplier:1}))]);
     return store.initializeRoom({roomId:id,mode:'free',seats:roster,game,deadlineMs:Date.now()+20000,ownerId:uuid(100)});
   }
   for(const id of Object.keys(products))await writeFact(id,'settled');
   const enabled={shieldRemaining:1,winMultiplier:2},disabled={shieldRemaining:0,winMultiplier:2};
   const one=uuid(11),two=uuid(12),three=uuid(13),bad=uuid(14);
   assert.equal(await admit(one,enabled),1);
   const first=(await store.loadRoom(one)).game_state;
   assert.deepEqual(restoreMatchItems(first).players[0],enabled);
   const hit=planMatchItemEffects(first,{snakes:{6:1}},6);
   assert.equal(hit.shieldUsed,true);
   const used={...first,players:first.players.map((p,i)=>i? p:{...p,pos:6}),matchItems:hit.nextMatchItems};
   await store.commitFencedTurn({roomId:one,ownerId:uuid(100),leaseEpoch:1,expectedRevision:0,
     game:used,deadlineMs:Date.now()+20000,receipt:{type:'roll',actorIndex:0,dice:6,outcome:{shieldUsed:true,reward:0}}});
   await writeFact('shielda','refunded');
   assert.equal(await admit(two,enabled),1);
   await writeFact('shieldb','refunded');
   assert.equal(await admit(three,disabled),1);
   assert.deepEqual(restoreMatchItems((await store.loadRoom(two)).game_state).players[0],enabled);
   const third=(await store.loadRoom(three)).game_state;
   assert.deepEqual(restoreMatchItems(third).players[0],disabled);
   assert.equal(planMatchItemEffects(third,{snakes:{6:1}},6).shieldUsed,false);
   assert.equal(planMatchItemEffects(third,{snakes:{}},100).winnerPoints,20);
   const preResumeReads=reads;
   assert.equal(await store.releaseRoomLease(one,uuid(100),1),true);
   await store.close(); store=create();
   const lease=await store.acquireRoomLease(one,uuid(101),30);
   assert.equal(lease.leaseEpoch,2);
   const restored=lease.checkpoint;
   assert.equal(Number(restored.revision),1);
   assert.deepEqual(restoreMatchItems(restored.game_state).players[0],disabled);
   assert.equal(planMatchItemEffects(restored.game_state,{snakes:{6:1}},6).shieldUsed,false);
   assert.equal(reads,preResumeReads);
   for(const corruption of [x=>x.slice(1),x=>[x[0],x[0],...x.slice(2)],x=>x.toReversed()])
     await assert.rejects(admit(bad,disabled,corruption),/ORIGIN_ROSTER_MISMATCH/);
   await assert.rejects(admit(bad,disabled,x=>x,[...seats.slice(0,3),{...seats[3],uid:uuid(82)}]),/ORIGIN_ROSTER_MISMATCH/);
   await assert.rejects(admit(bad,disabled,x=>x,[{...seats[0],verified:false},...seats.slice(1)]),/UNVERIFIED_ITEM_SEAT/);
   assert.equal(await store.loadRoom(bad),null);
   t.diagnostic('3 persisted rooms; 5 invalid admissions produced no room; 1 stored shield consumed; 0 entitlement reads on restore');
 }finally{
   await Promise.allSettled([write?.end(),read?.end(),store?.close()]);
   if(fs.existsSync(path.join(data,'postmaster.pid')))command('pg_ctl',['-D',data,'-m','immediate','-w','-t','8','stop']);
   fs.rmSync(root,{recursive:true,force:true});
 }
});
