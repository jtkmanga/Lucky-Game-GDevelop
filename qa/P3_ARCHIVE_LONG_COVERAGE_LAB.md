# P3: long leaderboard archive coverage (offline QA)

29 พ.ย. 2026 (Asia/Bangkok). Review against the separated-role base `0f45045671b04848459782c20bc404dbcf5abd89`. This report embeds an unmounted candidate and its tests. It is not a managed database migration, writer, scheduled task, or player route.

## Observed

- Exact older JavaScript: with free/vip epochs aligned to Sunday midnight in Bangkok, 56 days and 64 total archived periods pass; at 57 days both modes throw `ARCHIVE_COVERAGE_LIMIT` despite all 65 rows. A complete 417-row year fixture also fails.
- New read-only candidate: reads one independently attested mode through the existing archive reader login and RLS contract. Uses a single PostgreSQL `REPEATABLE READ READ ONLY` transaction, [one database-timestamp anchor and one shared snapshot](https://www.postgresql.org/docs/17/transaction-iso.html#XACT-REPEATABLE-READ). SQL validates canonical window boundaries, finds the first hole from adjacent intervals plus the history tail, and returns one metadata row, not archive payload, player data or a per-period list. A partial reader policy, malformed results or an unattested epoch fail closed. No new grants; the supplied epoch still needs independent operational proof.
- Coverage does scan that mode's metadata; it is not constant-time in database work. It has a statement timeout and bounded response. It does not truncate old history to make a report appear healthy.
- If the earliest hole is within the most recent seven closed periods, return `review_one`. An older hole returns `hold_aged_out` and reports the earliest hole only. Both outcomes are advice from one snapshot, not authority to close: the independent writer's lock/revalidation, canonical interval, verified epoch and seven-window write cap remain unchanged.
- Native PostgreSQL 17.12 via SCRAM loopback: 65 complete intervals and 417 complete intervals returned `nothing_to_close` for both modes. Seventh-window VIP hole produced `review_one` without blocking Free, eighth-window hole produced `hold_aged_out`, and zero-row range detected its missing tail. Invalid metadata and incomplete RLS were rejected. A second physical session appended between the initial clock and the gap scan; the ongoing report saw the old snapshot and the next read saw completion. Combined **7/7** (5 existing planner tests, exact old-limit reproduction, and native multi-assertion case).
- Permanent hosted archives, official epochs and scheduler remain **not activated**. No provider writes, deployment, UI changes or incremental cloud testing cost. No change to P3 or overall launch-readiness percentages. The separately pinned `ac871876` path is unaffected.

## Reproduce

On a disposable checkout of the separated-role base save these two files in `qa/archive-cutover-d15/`. Run `LUCKY_PG17_BIN=/absolute/pg17/bin LUCKY_PG_DRIVER=/absolute/node_modules/pg node --test qa/archive-cutover-d15/{catchup-plan,long-coverage-native}.test.cjs`. No hosted endpoints or credentials are needed. The harness creates a disposable local database, verifies the restricted reader contract, runs the cases, and stops/removes the cluster.

### long-coverage-reader.cjs
```javascript
'use strict';
// Disposable/offline proposal only. Call with a separately verified immutable
// epoch and the existing archive-only reader; never accept mode/epoch from HTTP.
const {getPeriod}=require('../../backend/storage/score-periods.cjs');
const {verifyArchiveReaderRole}=require('../../backend/railway/provisional-archive-reader.cjs');
const MIN=946684800000, MAX=253402214400000, CLOSED_CAP=7;
const sql=`WITH ordered AS (
 SELECT period_start_ms AS start_ms,period_end_ms AS end_ms,
        lag(period_end_ms,1,$2::bigint) OVER(ORDER BY period_start_ms) AS prev_end
 FROM game.leaderboard_archives WHERE mode=$1
), checked AS (
 SELECT count(*) AS n, max(end_ms) AS max_end,
        min(prev_end) FILTER(WHERE prev_end<start_ms) AS first_inner_gap,
        count(*) FILTER(WHERE start_ms<$2 OR start_ms>=$3
         OR (start_ms-$2)%$4<>0 OR end_ms-start_ms<>$4 OR prev_end>start_ms) AS invalid
 FROM ordered
)
SELECT n::text,invalid::text,
       LEAST(first_inner_gap,CASE WHEN COALESCE(max_end,$2)<$3 THEN COALESCE(max_end,$2) END)::text AS first_gap
FROM checked`;
function canonical(mode,ms){
 return Number.isSafeInteger(ms)&&ms>=MIN&&ms<=MAX&&getPeriod(mode,ms).startMs===ms;
}
function uint(x){
 if(typeof x!=='string'||!/^(0|[1-9][0-9]{0,15})$/.test(x))throw Error('ARCHIVE_COVERAGE_RESULT');
 const n=Number(x);
 if(!Number.isSafeInteger(n))throw Error('ARCHIVE_COVERAGE_RESULT');
 return n;
}
function interpret({mode,first,current,row}){
 const stride=current.endMs-current.startMs, open=current.startMs;
 const n=uint(row?.n), expected=(open-first)/stride;
 if(uint(row.invalid)>0||!Number.isInteger(expected)||n>expected)throw Error('ARCHIVE_COVERAGE_ROW');
 if(row.first_gap===null){
  if(n!==expected)throw Error('ARCHIVE_COVERAGE_RESULT');
  return {status:'nothing_to_close',target:null,missingOlder:[],verifiedCount:n};
 }
 const gap=uint(row.first_gap);
 if(n>=expected||gap<first||gap>=open||!canonical(mode,gap))throw Error('ARCHIVE_COVERAGE_RESULT');
 const period=getPeriod(mode,gap);
 if(gap<open-CLOSED_CAP*stride)
  return {status:'hold_aged_out',target:null,missingOlder:[period],verifiedCount:n};
 return {status:'review_one',target:period,missingOlder:[],verifiedCount:n};
}
async function inspectLongCoverage(pool,{mode,verifiedFrom,epochAttested,expectedLogin}){
 if(!['free','vip'].includes(mode))throw Error('ARCHIVE_CATCHUP_MODE');
 if(epochAttested!==true||!canonical(mode,verifiedFrom))throw Error('ARCHIVE_COVERAGE_UNVERIFIED');
 const client=await pool.connect();
 let failed;
 try {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await client.query("SET LOCAL statement_timeout TO '4s'");
  // First SELECT fixes both clock and MVCC snapshot. Parse neither app time nor
  // wall time from a later statement that could cross Bangkok midnight.
  const clock=await client.query("SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint::text AS now_ms");
  if(clock?.rowCount!==1)throw Error('ARCHIVE_COVERAGE_UNVERIFIED');
  const now=uint(clock.rows[0]?.now_ms);
  if(now<MIN||now>MAX)throw Error('ARCHIVE_COVERAGE_UNVERIFIED');
  const current=getPeriod(mode,now);
  if(verifiedFrom>current.startMs)throw Error('ARCHIVE_COVERAGE_EPOCH');
  await verifyArchiveReaderRole(client,expectedLogin);
  const result=await client.query(sql,[mode,verifiedFrom,current.startMs,current.endMs-current.startMs]);
  if(result?.rowCount!==1||result.rows?.length!==1)throw Error('ARCHIVE_COVERAGE_UNVERIFIED');
  const report=interpret({mode,first:verifiedFrom,current,row:result.rows[0]});
  await client.query('COMMIT');
  return report;
 }catch(e){
  try{await client.query('ROLLBACK');}catch(rollback){failed=rollback;}
  throw e;
 }finally{client.release(failed);}
}
module.exports={inspectLongCoverage};
```

### long-coverage-native.test.cjs
```javascript
'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process'),{mkdtempSync,rmSync,writeFileSync}=require('node:fs');
const {tmpdir}=require('node:os'),{join,isAbsolute}=require('node:path');
const {randomBytes}=require('node:crypto'),net=require('node:net');
const {getPeriod}=require('../../backend/storage/score-periods.cjs');
const {selectNextCatchup}=require('./catchup-plan.cjs');
const {inspectLongCoverage}=require('./long-coverage-reader.cjs');
const DAY=86400000,week=7*DAY,login='fixture_reader';
test('reproduces the earlier global limit at 65 complete periods',()=>{
 const epoch=Date.parse('2026-11-28T17:00:00Z');
 for(const days of [56,57,365]){
  const nowMs=epoch+days*DAY, verifiedFrom={free:epoch,vip:epoch}, archives=[];
  for(const mode of ['free','vip'])for(let t=epoch;t<getPeriod(mode,nowMs).startMs;){
   const p=getPeriod(mode,t);archives.push(p);t=p.endMs;
  }
  assert.equal(archives.length,days+Math.floor(days/7));
  for(const mode of ['free','vip']){
   const f={mode,verifiedFrom,nowMs,archives,completeRead:true};
   if(days===56)assert.equal(selectNextCatchup(f).status,'nothing_to_close');
   else assert.throws(()=>selectNextCatchup(f),/ARCHIVE_COVERAGE_LIMIT/);
  }
 }
});
test('PostgreSQL 17 bounded coverage: 65 plus one year, current/old holes, invalid rows and consistent concurrent append', {timeout:30000},async t=>{
 const bin=process.env.LUCKY_PG17_BIN,dep=process.env.LUCKY_PG_DRIVER;
 assert.ok(isAbsolute(bin||'')&&isAbsolute(dep||''));
 const {Pool}=require(dep);
 const dir=mkdtempSync(join(tmpdir(),'archive-long-local-'));
 const pw=randomBytes(24).toString('hex');
 const run=(cmd,args,input)=>{
  const p=spawnSync(join(bin,cmd),args,{encoding:'utf8',input,timeout:11000});assert.ifError(p.error);
  assert.equal(p.status,0,p.stderr);return p.stdout;
 };
 const probe=net.createServer();
 await new Promise((resolve,reject)=>probe.once('error',reject).listen(0,'127.0.0.1',resolve));
 const port=probe.address().port;
 await new Promise((resolve,reject)=>probe.close(err=>err?reject(err):resolve()));
 assert.match(run('postgres',['--version']),/^postgres \(PostgreSQL\) 17\./);
 const root=join(dir,'db');
 let started=false;
 const pools=[];
 t.after(async()=>{try{
  await Promise.allSettled(pools.map(p=>p.end()));
  if(started)run('pg_ctl',['-D',root,'-m','fast','-w','stop']);
 }finally{rmSync(dir,{recursive:true,force:true});}});
 const dbOpts={host:'127.0.0.1',port,database:'postgres',password:pw,max:2,statement_timeout:4000};
 const pwfile=join(dir,'pw');writeFileSync(pwfile,pw+'\n',{mode:0o600});
 run('initdb',['-D',root,'-U','fixture_admin','-A','scram-sha-256','--no-locale','-E','UTF8','--pwfile='+pwfile]);rmSync(pwfile);
 run('pg_ctl',['-D',root,'-l',join(dir,'server.log'),'-o',"-p "+port+" -h 127.0.0.1 -k ''",'-w','start']);
 started=true;
 const admin=new Pool({...dbOpts,user:'fixture_admin'});pools.push(admin);
 // Minimal disposable schema/roles for testing the real read-only contract.
 // Historical fixture writes are done only by the local superuser, not the closer.
 await admin.query(`
 CREATE SCHEMA game; CREATE SCHEMA auth; REVOKE ALL ON SCHEMA auth FROM PUBLIC;
 CREATE ROLE lucky_qa_archive_reader NOLOGIN NOBYPASSRLS;
 CREATE ROLE lucky_qa_archive_writer NOLOGIN NOBYPASSRLS;
 CREATE ROLE fixture_reader LOGIN PASSWORD '${pw}' NOBYPASSRLS;
 GRANT lucky_qa_archive_reader TO fixture_reader;
 CREATE TABLE game.players(uid uuid);
 CREATE TABLE game.score_events(points int);
 CREATE FUNCTION game.qa_archive_ranked_totals(text,bigint,bigint) RETURNS int LANGUAGE sql AS 'SELECT 0';
 REVOKE EXECUTE ON FUNCTION game.qa_archive_ranked_totals(text,bigint,bigint) FROM PUBLIC;
 CREATE TABLE game.leaderboard_archives(mode text NOT NULL,period_start_ms bigint NOT NULL,period_end_ms bigint NOT NULL,
 snapshot jsonb NOT NULL DEFAULT '[]',PRIMARY KEY(mode,period_start_ms));
 ALTER TABLE game.leaderboard_archives ENABLE ROW LEVEL SECURITY;
 GRANT USAGE ON SCHEMA game TO lucky_qa_archive_reader;
 GRANT SELECT(mode,period_start_ms,period_end_ms,snapshot) ON game.leaderboard_archives TO lucky_qa_archive_reader;
 CREATE POLICY qa_archive_read ON game.leaderboard_archives FOR SELECT TO lucky_qa_archive_reader USING (true);
 `);
 const reader=new Pool({...dbOpts,user:login});pools.push(reader);
 const now=Number((await admin.query("SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS ms")).rows[0].ms);
 const open=Object.fromEntries(['free','vip'].map(m=>[m,getPeriod(m,now).startMs]));
 const epoch=(mode,size)=>open[mode]-size*(mode==='free'?week:DAY);
 async function seed(freeN,vipN){
  await admin.query('TRUNCATE game.leaderboard_archives');
  for(const [m,n,step] of [['free',freeN,week],['vip',vipN,DAY]])
   await admin.query(`INSERT INTO game.leaderboard_archives(mode,period_start_ms,period_end_ms)
     SELECT $1, x,x+$4 FROM generate_series($2::bigint,$3::bigint,$4::bigint) x`,[m,epoch(m,n),open[m]-step,step]);
 }
 function read(mode,n,pool=reader,override={}){
  return inspectLongCoverage(pool,{mode,verifiedFrom:epoch(mode,n),epochAttested:true,expectedLogin:login,...override});
 }
 for(const [a,b] of [[8,57],[52,365]]){
  await seed(a,b);
  for(const [m,n] of [['free',a],['vip',b]])
   assert.deepEqual(await read(m,n),{status:'nothing_to_close',target:null,missingOlder:[],verifiedCount:n});
 }
 const deleteVip=ms=>admin.query("DELETE FROM game.leaderboard_archives WHERE mode='vip' AND period_start_ms=$1",[ms]);
 const appendVip=ms=>admin.query("INSERT INTO game.leaderboard_archives(mode,period_start_ms,period_end_ms) VALUES('vip',$1,$2)",[ms,ms+DAY]);
 const recent=open.vip-7*DAY,older=recent-DAY;
 await deleteVip(recent);
 assert.deepEqual(await read('vip',365),{status:'review_one',target:getPeriod('vip',recent),missingOlder:[],verifiedCount:364});
 assert.equal((await read('free',52)).status,'nothing_to_close');
 await deleteVip(older);
 assert.deepEqual(await read('vip',365),{status:'hold_aged_out',target:null,missingOlder:[getPeriod('vip',older)],verifiedCount:363});
 await appendVip(older);
 const twoSessions={async connect(){
  const c=await reader.connect();
  return {async query(sql,args){
   const r=await c.query(sql,args);
   if(sql.includes('floor(extract(epoch FROM statement_timestamp())')){
    assert.equal((await c.query('SHOW transaction_isolation')).rows[0].transaction_isolation,'repeatable read');
    assert.equal((await c.query('SHOW transaction_read_only')).rows[0].transaction_read_only,'on');
    await appendVip(recent);
   }return r;
  },release:err=>c.release(err)};
 }};
 assert.equal((await read('vip',365,twoSessions)).target.startMs,recent);
 assert.equal((await read('vip',365)).status,'nothing_to_close');
 await admin.query("CREATE POLICY partial ON game.leaderboard_archives AS RESTRICTIVE FOR SELECT TO fixture_reader USING (mode='free')");
 await assert.rejects(read('vip',365),/ARCHIVE_READER_CONTRACT/);
 await admin.query('DROP POLICY partial ON game.leaderboard_archives');
 await assert.rejects(read('vip',365,reader,{epochAttested:false}),/UNVERIFIED/);
 await admin.query("UPDATE game.leaderboard_archives SET period_end_ms=period_end_ms+1 WHERE mode='vip' AND period_start_ms=$1",[recent]);
 await assert.rejects(read('vip',365),/ARCHIVE_COVERAGE_ROW/);
 assert.equal((await read('free',52)).status,'nothing_to_close');
 await seed(0,1);
 await deleteVip(open.vip-DAY);
 assert.deepEqual(await read('vip',1),{status:'review_one',target:getPeriod('vip',open.vip-DAY),missingOlder:[],verifiedCount:0});
 assert.equal((await read('free',0)).verifiedCount,0);
});
```
