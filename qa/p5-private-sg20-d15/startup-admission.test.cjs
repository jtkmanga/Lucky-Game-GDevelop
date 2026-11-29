'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {proveStartup,expected,SQL}=require('./startup-admission.cjs');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const now=1795926720000;
const plan=()=>({run:id(20),ref:'tpwmcozkzlvolehozzri',roster:Array.from({length:20},(_,i)=>id(i+40)),intake:now+7000,expiry:now+9000,timer:1200});
function row(p){
 const x=expected(p);
 return {run_id:x.run,project_ref:x.ref,writer:x.role,roster_hash:x.digest,player_limit:20,room_limit:5,
 intake_ms:String(x.intake),expiry_ms:String(x.expiry),db_now_ms:String(now),timer_ms:1200,
 pg_number:170012,timer_source:'database user',prepared:0,
 expiry_matches_role:true,restricted:true,exact_session:true,standalone:true,legacy_denied:true,marker_readonly:true,no_scores:true};
}
test('live query shape is SELECT-only and a valid fixture proves scope',async()=>{
 const p=plan();assert.match(SQL,/^SELECT/);
 const a=await proveStartup({query:async q=>{assert.equal(q,SQL);return {rows:[row(p)]};}},p,()=>now);
 assert.deepEqual(a,{scopeVerified:true,players:20,rooms:5});
});
for(const key of ['expiry_matches_role','restricted','exact_session','standalone','legacy_denied','marker_readonly','no_scores']){
 test('denies '+key,async()=>{const p=plan(),r=row(p);r[key]=false;
 await assert.rejects(proveStartup({query:async()=>({rows:[r]})},p,()=>now),/READBACK_REJECTED/);});
}
for(const [key,value] of [
 ['run_id',id(999)],['roster_hash','wrong'],['project_ref','llbkxnazkliskzcureec'],
 ['timer_source','session'],['prepared',1],['player_limit',21],['db_now_ms',String(now+9000)],
]){
 test('denies drift '+key,async()=>{const p=plan(),r=row(p);r[key]=value;
 await assert.rejects(proveStartup({query:async()=>({rows:[r]})},p,()=>now),/READBACK_REJECTED/);});
}
test('rejects query error without copying provider contents',async()=>{
 await assert.rejects(proveStartup({query:async()=>{throw Error('redact');}},plan()),e=>e.message==='SG20_STARTUP_QUERY_FAILED');
});
test('bad expected plan fails before database tap',async()=>{
 const p=plan();p.roster[1]=p.roster[0];let tapped=0;
 await assert.rejects(proveStartup({query:async()=>{tapped++;}},p),/PLAN_REJECTED/);
 assert.equal(tapped,0);
});
