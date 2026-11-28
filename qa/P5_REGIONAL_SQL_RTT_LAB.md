# P5: read-only Virginia vs Singapore latency probe

29 พ.ย. 2026 เวลาไทย. QA preparation only, not a service or deployment. Background: the exact Staging diagnostic `ac871876` reports profile read/seat bind about 237–243 ms with warm checkout 0–1 ms, while browser match still missed 10 seconds. Compare the path before changing the game's region.

## Scoped test proposed, not started

Use two temporary [Railway isolated Sandboxes](https://docs.railway.com/sandboxes), one in Virginia `us-east4-eqdc4a` and one in Singapore `asia-southeast1-eqsg3a`. Confirm actual facility via Sandbox metadata, not an edge header or the script's claimed region. They are a new compute resource within the existing staging environment, not replacements for the active service. Require exact environments, no public domain, no private networking, no volume/checkpoint, no app traffic and no Production. The dashboard showed no active Sandbox and Trial balance $4.96. CLI does not accept an explicit region for new Sandboxes; use the official authenticated Sandbox SDK/API and a short-lived staging-only credential if the active integration cannot expose the control. Do not create or log a broad-scoped token, or ask for it in chat. Stop without creating anything if secure access, target placement, destruction, resource ceiling or budget cannot be verified.

Limit each to 1 vCPU/1 GB and at most five allocated minutes, 1-minute idle teardown (backup only) and explicit destruction/readback on any exit. Use a time-bounded command; no keepalive, daemon or auto-retry. Documented [VM rates](https://docs.railway.com/pricing/plans#vm-pricing) give at most approximately $0.0232 compute under those caps, excluding egress. Requested combined Trial credit ceiling **$0.05**, 10-minute end-to-end scope, no upgrade or payment. This is a planning estimate, not actual billing; abort rather than use larger default VMs or incur a new charge outside scope. Existing staging service settings and app deploy do not change.

Use the same verified Singapore [Supavisor Session Pooler](https://supabase.com/docs/guides/database/connecting-to-postgres#shared-pooler-session-mode) port 5432, pinned pg 8.23.1 and verified CA. One fresh least-privilege PostgreSQL role, NOINHERIT/no privilege-bearing memberships, no game/auth schema grant, and read-only default for postgres. Permit login only in the experiment, expires ≤10 minutes; use a secret input, no argv/log/history or GitHub values. Do not copy credentials from the retired game pilot. Role guard verifies exact login, expiry, schema/database isolation and read-only transaction before a constant query. Disable login and clear password, drain only that role's remaining idle sessions if necessary, drop it, then read back zero role/sessions and no changes to staging ledger, game, or active service.

Measure connect separately, 3 warmups and 20 serial `SELECT 1` per region on a single warmed session. Compare median and p95 (n=20 descriptive only), not a promise about UI/capacity. An appreciably lower Singapore median, e.g. at least 50 ms and with repeatable separation, merits a later separately approved game pilot; if the gap is weak or noisy, focus on query count and late readiness/fanout measurements. Either result is only about the sandbox path to the pooler, not a production go/no-go. No user login, account data or board artifacts in this test.

## Verified locally

4/4 unit tests passed: target/TLS validation; bounded fixed serial queries; failure closed on role or result; no retry and cleanup. Native PG17.12/pg 8.23.1 loopback: connect 8.65 ms, warm min/median/p95/max 0.03/0.05/0.09/0.09 ms (n=20). The existing guard rejected explicit game-schema grant drift and session count returned to 0. Native fixture was not TLS/Supavisor; the validated real CA and pinned target are covered separately by unit checks. No comparison region has run, no cloud spend, readiness remains 55%.

Reproduce using the code below in a QA-only QA directory at root with exact `ac871876` source beside it, or adjust the test's CA fixture path to its pinned certificate. Use `node --test probe.test.cjs`. Run `PGBIN=/path/to/pg17/bin NODE_PATH=/path/to/runtime/node_modules bash native.sh` for the disposable loopback test. The script exits nonzero on live guard failure and only emits sanitized JSON.

### probe.cjs
```javascript
'use strict';
// QA-only; no listeners, configuration changes, retries, or hosted default.
const {performance}=require('node:perf_hooks');
const {readFileSync}=require('node:fs');
const {X509Certificate}=require('node:crypto');
const REF='tpwmcozkzlvolehozzri';
const HOST='aws-0-ap-southeast-1.pooler.supabase.com';
const FP='80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA';
const COUNT=20, WARMUP=3;
function fail(code){throw Object.assign(Error(code),{code});}
function parse(env,now=Date.now()){
 const region=env.LUCKY_QA_REGION;
 if(!['us-east4-eqdc4a','asia-southeast1-eqsg3a'].includes(region))fail('RTT_REGION');
 let u;try{u=new URL(env.LUCKY_QA_REGIONAL_DATABASE_URL);}catch{fail('RTT_TARGET');}
 const role=u.username.split('.')[0];
 if(u.protocol!=='postgresql:'||u.hostname!==HOST||u.port!=='5432'||u.pathname!=='/postgres'||
   u.username!==role+'.'+REF||!/^lucky_p5_rtt_[0-9a-f]{16}$/.test(role)||!u.password||u.search||u.hash)
  fail('RTT_TARGET');
 let ca,cert;try{ca=readFileSync(env.LUCKY_QA_POSTGRES_CA);cert=new X509Certificate(ca);}catch{fail('RTT_CA');}
 if(!cert.ca||cert.fingerprint256!==FP||Date.parse(cert.validFrom)>now||Date.parse(cert.validTo)<=now)fail('RTT_CA');
 return {region,role,options:{connectionString:u.href,ssl:{ca,rejectUnauthorized:true},
  application_name:'lucky-p5-regional-rtt',connectionTimeoutMillis:3000,statement_timeout:2000,query_timeout:3000}};
}
const guard=`SELECT
  current_user::text=$1 AND session_user=current_user AND current_database()='postgres' AS exact_role,
  current_setting('default_transaction_read_only')='on' AS default_readonly,
  current_setting('transaction_read_only')='on' AS readonly,
  EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolcanlogin AND NOT
     (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
     AND rolvaliduntil>statement_timestamp() AND rolvaliduntil<=statement_timestamp()+interval '15 minutes') AS least_role,
  NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=current_user)) AS no_memberships,
  has_schema_privilege(current_user,'game','USAGE') IS FALSE AND
  has_schema_privilege(current_user,'auth','USAGE') IS FALSE AND
  has_schema_privilege(current_user,'public','CREATE') IS FALSE AND
  has_database_privilege(current_user,current_database(),'CREATE') IS FALSE AS isolated`;
const keys=['exact_role','default_readonly','readonly','least_role','no_memberships','isolated'];
const round=x=>Math.round(x*100)/100;
async function measure(c,{role,region},clock=()=>performance.now()){
 const started=clock();
 await c.connect();
 const connect=round(clock()-started);
 let opened=false;
 try{
  await c.query('BEGIN READ ONLY');
  opened=true;
  const q=await c.query(guard,[role]);
  if(q.rows.length!==1||keys.some(k=>q.rows[0][k]!==true))fail('RTT_ROLE');
  const samples=[];
  for(let i=0;i<COUNT+WARMUP;i++){
   const t=clock(),r=await c.query('SELECT 1 AS probe'),took=clock()-t;
   if(r.rows.length!==1||r.rows[0].probe!==1||!Number.isFinite(took)||took<0)fail('RTT_RESULT');
   if(i>=WARMUP)samples.push(took);
  }
  samples.sort((a,b)=>a-b);
  const n=samples.length;
  return {pass:true,region,n,warmup:WARMUP,connectMs:connect,
   warmMs:{min:round(samples[0]),median:round((samples[n/2-1]+samples[n/2])/2),p95:round(samples[Math.ceil(n*.95)-1]),max:round(samples[n-1])}};
 }finally{
  try{if(opened)await c.query('ROLLBACK');}finally{await c.end();}
 }
}
async function main(){
 const spec=parse(process.env);
 const {Client}=require('pg');
 const watchdog=setTimeout(()=>{process.stdout.write('{"pass":false,"code":"RTT_DEADLINE"}\n');process.exit(2);},26000);
 try{const result=await measure(new Client(spec.options),spec);process.stdout.write(JSON.stringify(result)+'\n');}finally{clearTimeout(watchdog);}
}
if(require.main===module) main().catch(e=>{
 const code=/^RTT_[A-Z_]+$|^[0-9A-Z]{5}$|^E[A-Z]+$/.test(e.code??'')?e.code:'RTT_FAILED';
 process.stdout.write(JSON.stringify({pass:false,code})+'\n');process.exitCode=1;
});
module.exports={parse,measure};
```

### native.sh
```bash
#!/usr/bin/env bash
set -euo pipefail
: "${PGBIN:?PostgreSQL 17 bin directory}"
D=$(mktemp -d); trap '"$PGBIN/pg_ctl" -D "$D/db" -m fast -w stop >/dev/null 2>&1 || true; rm -rf "$D"' EXIT
port=${LUCKY_QA_PORT:-55281}
umask 077
pw=$(node -p "require('node:crypto').randomBytes(20).toString('hex')")
echo "$pw" > "$D/password"
"$PGBIN/initdb" -D "$D/db" --no-locale --encoding=UTF8 --auth=scram-sha-256 --pwfile="$D/password" -U qa_admin >/dev/null
rm "$D/password"
"$PGBIN/pg_ctl" -D "$D/db" -l "$D/log" -o "-h 127.0.0.1 -k '' -p $port" -w start >/dev/null
export PGPASSWORD="$pw"
{
 echo 'CREATE SCHEMA game; CREATE SCHEMA auth; REVOKE ALL ON SCHEMA game,auth FROM PUBLIC; REVOKE CREATE ON SCHEMA public FROM PUBLIC;'
 printf "CREATE ROLE lucky_p5_rtt_0123456789abcdef LOGIN NOSUPERUSER NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '%s' VALID UNTIL '%s';\n" "$pw" "$(date -u -d '+4 minutes' +%FT%TZ)"
 echo 'ALTER ROLE lucky_p5_rtt_0123456789abcdef IN DATABASE postgres SET default_transaction_read_only = on;'
} | "$PGBIN/psql" -Xq -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port" -U qa_admin -d postgres
export LUCKY_LOCAL_PROBE_PORT="$port"
cd "$(dirname "$0")"
node <<'JS'
const {Client}=require('pg'), assert=require('node:assert/strict');
const {measure}=require('./probe.cjs');
const host='127.0.0.1',port=Number(process.env.LUCKY_LOCAL_PROBE_PORT),database='postgres',password=process.env.PGPASSWORD;
const role='lucky_p5_rtt_0123456789abcdef';
const make=user=>new Client({host,port,database,password,user,statement_timeout:2000});
async function main(){
 const result=await measure(make(role),{region:'loopback_fixture',role});
 assert.equal(result.n,20); assert.equal(result.pass,true);
 const admin=make('qa_admin');await admin.connect();
 try{
  await admin.query('GRANT USAGE ON SCHEMA game TO '+role);
  await assert.rejects(measure(make(role),{region:'loopback_fixture',role}),/RTT_ROLE/);
  const check=await admin.query('SELECT count(*)::int n FROM pg_stat_activity WHERE usename=$1',[role]);
  assert.equal(check.rows[0].n,0);
 }finally{await admin.end();}
 console.log(JSON.stringify(result));
 console.log('Native role drift rejected, sessions clean');
}
main().catch(e=>{console.error(e.code||e.message);process.exitCode=1;});
JS
```

### probe.test.cjs
```javascript
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {parse,measure}=require('./probe.cjs');
const role='lucky_p5_rtt_0123456789abcdef';
const target='postgresql://'+role+'.tpwmcozkzlvolehozzri:synthetic@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres';
const config={LUCKY_QA_REGION:'us-east4-eqdc4a',LUCKY_QA_REGIONAL_DATABASE_URL:target,
 LUCKY_QA_POSTGRES_CA:path.resolve(__dirname,'../free4-telemetry-d15/prod-ca-2021.crt')};
const guard={exact_role:true,default_readonly:true,readonly:true,least_role:true,no_memberships:true,isolated:true};
test('reject wrong region, target, direct/prod ports and certificate overrides',()=>{
 const opts=parse(config);
 assert.equal(opts.role,role);
 assert.equal(opts.options.ssl.rejectUnauthorized,true);
 for(const u of [target.replace(':5432',':6543'),target.replace('tpwmcozkzlvolehozzri','llbkxnazkliskzcureec'),
  target.replace('aws-0-ap-southeast-1.pooler.supabase.com','example.invalid'),
  target.replace(role,'postgres'),target+'?sslmode=disable'])
  assert.throws(()=>parse({...config,LUCKY_QA_REGIONAL_DATABASE_URL:u}),/RTT_TARGET/);
 assert.throws(()=>parse({...config,LUCKY_QA_REGION:'other'}),/RTT_REGION/);
 assert.throws(()=>parse({...config,LUCKY_QA_POSTGRES_CA:__filename}),/RTT_CA/);
});
function fixture(verdict=guard,onProbe=()=>({rows:[{probe:1}]})){
 let now=0,calls=[];
 return {calls,clock:()=>now,client:{
  async connect(){calls.push('connect');now+=73;},async end(){calls.push('end');},
  async query(sql,values){calls.push(sql);
   if(sql.includes('current_user')){assert.deepEqual(values,[role]);return {rows:[verdict]};}
   if(sql==='SELECT 1 AS probe'){now+=17;return onProbe();}
   assert.ok(sql==='BEGIN READ ONLY'||sql==='ROLLBACK');return {rows:[]};
  }
 }};
}
test('separate connect, exactly three warm-up plus twenty serial probes and no data in output',async()=>{
 const {clock,client,calls}=fixture(),x=await measure(client,{role,region:'us-east4-eqdc4a'},clock);
 assert.deepEqual(x,{pass:true,region:'us-east4-eqdc4a',n:20,warmup:3,connectMs:73,warmMs:{min:17,median:17,p95:17,max:17}});
 assert.equal(calls.filter(s=>s==='SELECT 1 AS probe').length,23);
 assert.deepEqual(calls.slice(-2),['ROLLBACK','end']);
});
test('ask no probe SQL for any role mismatch and close connection',async()=>{
 for(const key of Object.keys(guard)){
  const {clock,client,calls}=fixture({...guard,[key]:false});
  await assert.rejects(measure(client,{role},clock),/RTT_ROLE/);
  assert.ok(!calls.includes('SELECT 1 AS probe'));assert.deepEqual(calls.slice(-2),['ROLLBACK','end']);
 }
});
test('bad probe row fails without retry and always releases transaction and socket',async()=>{
 const {clock,client,calls}=fixture(guard,()=>({rows:[{probe:7}]}));
 await assert.rejects(measure(client,{role},clock),/RTT_RESULT/);
 assert.equal(calls.filter(s=>s==='SELECT 1 AS probe').length,1);
 assert.deepEqual(calls.slice(-2),['ROLLBACK','end']);
});
```

