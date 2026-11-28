'use strict';
// Run from an approved execution host with port 5432 egress. Supply the
// sealed planned Staging vars in the environment, never CLI arguments.
const {Pool}=require('pg');
const {performance}=require('node:perf_hooks');
const {readHosted}=require('../../backend/railway/staging-free4-host.cjs');
const {verifyWriter,verifyWriterExpiry}=require('../../backend/railway/staging-free4-scope.cjs');
const {rollMailbox}=require('../../backend/railway/roll-mailbox.cjs');
async function main(){
 const started=performance.now();
 const h=readHosted();
 if(!h)throw Object.assign(Error('Hosted writer disabled'),{code:'P5_HOST_DISABLED'});
 const pool=new Pool({...h.poolOptions(),max:1});
 try{
  await rollMailbox(pool).checkStartup();
  await verifyWriter(pool,h.scope);
  await verifyWriterExpiry(pool,h.scope);
  process.stdout.write(JSON.stringify({pass:true,checks:['session_pooler_tls','exact_role','exact_scope','expiry','rls'],elapsedMs:Math.round(performance.now()-started)})+'\n');
 }finally{await pool.end();}
}
main().catch(e=>{
 const code=typeof e.code==='string'&&/^(?:[0-9A-Z]{5}|P5_[0-9A-Z_]+|E[A-Z_]+)$/.test(e.code)?e.code:'P5_PROBE_FAILED';
 process.stderr.write(JSON.stringify({pass:false,code})+'\n');
 process.exitCode=1;
});
