'use strict';
const assert=require('node:assert/strict'),test=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {requireArchiveWriterQaProfile}=require('../../backend/supabase/archive-writer-startup.cjs');
const env={LUCKY_ARCHIVE_WRITER_QA:'true',RAILWAY_ENVIRONMENT_NAME:'staging',
 RAILWAY_PROJECT_ID:'5d695e45-30fe-4b08-b0d0-0b0d250937eb',
 RAILWAY_ENVIRONMENT_ID:'e0202327-924e-4913-9a3b-6c4493b2c31b',
 LUCKY_ISOLATED_STAGING_SUPABASE_REF:'tpwmcozkzlvolehozzri',
 LUCKY_ISOLATED_STAGING_POOLER_HOST:'aws-0-ap-southeast-1.pooler.supabase.com'};
const vip={mode:'vip',cutoffMs:Date.now()+60000};
test('archive writer opt-in cannot select a shared project, wrong environment, stale or other pilot',()=>{
 assert.doesNotThrow(()=>requireArchiveWriterQaProfile(env,vip));
 for(const key of Object.keys(env))
  assert.throws(()=>requireArchiveWriterQaProfile({...env,[key]:'wrong'},vip),/requires the active bounded isolated/);
 for (const p of [undefined,{...vip,mode:'free'},{...vip,cutoffMs:Date.now()-1}])
  assert.throws(()=>requireArchiveWriterQaProfile(env,p),/requires the active bounded isolated/);
});
test('packed listener wires startup assertion and fence, without a closer or DDL',()=>{
 const runtime=path.resolve(__dirname,'../../railway-runtime');
 const f=p=>fs.readFileSync(path.join(runtime,'backend',p),'utf8');
 const boot=f('railway/secure-server.cjs'),store=f('supabase/game-store.cjs');
 assert.match(boot,/requireArchiveWriterQaProfile\(process.env,pilot\)/);
 assert.match(boot,/atomicVip:true,archiveFence:true/);
 assert.match(boot,/health:\(\)=>store\.health\(\)/);
 assert.match(store,/archiveFence\?.+\.createArchiveFencedLeaseStore\(pool,pilot\):createRoomLeaseStore/);
 assert.match(store,/if\(archiveFence\)await leases\.assertStartup\(\)/);
 assert.equal(fs.existsSync(path.join(runtime,'backend/railway/archive-previous-candidate.cjs')),false);
 assert.equal(fs.readdirSync(path.join(runtime,'backend/supabase')).filter(x=>x.endsWith('.sql')).length,0);
 assert.equal(spawnSync(process.execPath,['--check',path.join(runtime,'backend/railway/secure-server.cjs')]).status,0);
});
