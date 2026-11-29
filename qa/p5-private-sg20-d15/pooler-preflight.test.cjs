'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {plan,verify,SQL}=require('./pooler-preflight.cjs');
const ref='tpwmcozkzlvolehozzri', role='lg_p5p_'+'a'.repeat(24),now=1795926720000;
const dsn='postgresql://'+role+'.'+ref+':synthetic%40password@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres';
const caPem='-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----';
const p=plan({dsn,role,caPem});
const good=()=>({role,login:role,version_num:170012,prepared_transactions:0,db_now_ms:String(now),
 transaction_timeout_ms:1200,timer_source:'database user',scoped_role_live:true,no_role_memberships:true,legacy_denied:true});
const cfg=()=>({authorizedPeer:true,expectedTimerMs:1200,now,observedAfter:now+100,
 expectedMarker:{dbRef:ref,role,intakeStopMs:now+3000,expiryMs:now+5000}});
test('TLS and exact session role plan; read-only SQL',()=>{
 assert.equal(p.params.password,'synthetic@password');assert.equal(p.params.ssl.rejectUnauthorized,true);
 assert.equal(verify(p,[good()],cfg()).transactionTimeoutMs,1200);
 assert.match(SQL,/^SELECT/);assert.doesNotMatch(SQL,/\b(?:INSERT|UPDATE|DROP|SET ROLE)\b/i);
});
for(const [name,url] of [
 ['transaction port',dsn.replace('5432','6543')],['legacy user',dsn.replace(role,'postgres')],
 ['production ref',dsn.replace(ref,'llbkxnazkliskzcureec')],['TLS override',dsn+'?sslmode=disable'],
 ['other pooler',dsn.replace('aws-0','aws-1')],
])test('reject '+name,()=>assert.throws(()=>plan({dsn:url,role,caPem}),/WRONG_SESSION_POOLER/));
for(const [name,modify] of [
 ['stored rather than verified TLS',(_r,c)=>c.authorizedPeer=false],
 ['runtime readback legacy access',r=>r.legacy_denied=false],
 ['older Postgres',r=>r.version_num=160012],
 ['prepared xacts enabled',r=>r.prepared_transactions=1],
 ['session override masquerading as role default',r=>r.timer_source='session'],
 ['drain budget too short',(_r,c)=>c.expectedMarker.expiryMs--],
 ['external role membership',r=>r.no_role_memberships=false],
 ['different auth login',r=>r.login='postgres'],
 ['clock skew',r=>r.db_now_ms=String(now+9000)],
])test('reject '+name,()=>{const r=good(),c=cfg();modify(r,c);assert.throws(()=>verify(p,[r],c),/NOT_VERIFIED/);});
