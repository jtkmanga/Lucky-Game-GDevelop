'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {expected}=require('./startup-admission.cjs');
const {verifyManagedStartup}=require('./managed-startup-probe.cjs');
const id=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
const host='aws-0-ap-southeast-1.pooler.supabase.com';
function lab(){
 const manifest={ref:'tpwmcozkzlvolehozzri',run:id(1),roster:Array.from({length:20},(_,i)=>id(i+20)),
  intake:Date.now()+5000,expiry:Date.now()+7000,timer:1200}, e=expected(manifest);
 const m={query:0,closed:0};
 const peer={authorized:true,encrypted:true,servername:host};
 class Client{
  constructor(p){this.connection={stream:peer};assert.equal(p.ssl.rejectUnauthorized,true);assert.equal(p.host,host);}
  async connect(){if(m.badConnect)throw Error('private driver detail');}
  async query(){m.query++;return {rows:[{
   run_id:e.run,project_ref:e.ref,writer:e.role,roster_hash:e.digest,player_limit:20,room_limit:5,
   intake_ms:String(e.intake),expiry_ms:String(e.expiry),db_now_ms:String(Date.now()),timer_ms:1200,
   pg_number:170012,timer_source:'database user',prepared:0,
   expiry_matches_role:true,restricted:true,exact_session:true,standalone:true,legacy_denied:true,marker_readonly:true,no_scores:true,
   ...(m.drift?{roster_hash:'wrong'}:{})
  }]};}
  async end(){m.closed++;}
 }
 return {m,peer,p:{manifest,Client,dsn:'postgresql://'+e.role+'.'+e.ref+':fake@'+host+':5432/postgres',
  caPem:'-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----'}};
}
test('fresh authorized session reads marker and closes before PAAS startup action',async()=>{
 const {m,p}=lab();assert.equal((await verifyManagedStartup(p)).scopeVerified,true);
 assert.deepEqual(m,{query:1,closed:1});
});
for(const k of ['encrypted','authorized','servername'])test('denies socket '+k+' before query',async()=>{
 const {m,peer,p}=lab();peer[k]=false;await assert.rejects(verifyManagedStartup(p),/TLS_NOT_VERIFIED/);
 assert.deepEqual(m,{query:0,closed:1});
});
test('refuses driver failure without including credential detail',async()=>{
 const {m,p}=lab();m.badConnect=true;await assert.rejects(verifyManagedStartup(p),e=>e.message==='SG20_MANAGED_CONNECT_FAILED');
 assert.equal(m.query,0);assert.equal(m.closed,1);
});
test('never returns scope verified if managed marker differs',async()=>{
 const {m,p}=lab();m.drift=true;await assert.rejects(verifyManagedStartup(p),/READBACK_REJECTED/);
 assert.equal(m.closed,1);
});
