'use strict';
const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../..');
const {readReadPilot,readFixtureArchive,archiveReaderOptions,verifyPilotReader}=require('../../backend/railway/provisional-archive-pilot.cjs');
const ref='tpwmcozkzlvolehozzri',host='aws-0-ap-southeast-1.pooler.supabase.com';
const now=Date.parse('2026-11-28T12:00:00Z'),a='aaaaaaaa-0000-4000-8000-000000000001',b='aaaaaaaa-0000-4000-8000-000000000002';
const flags={LUCKY_PREVIOUS_ARCHIVE_QA:'true',LUCKY_FREE4_PILOT:'true',LUCKY_FREE4_PILOT_UIDS:a+','+b,
 LUCKY_FREE4_PILOT_CUTOFF_MS:String(now+60000),RAILWAY_ENVIRONMENT_NAME:'staging',
 RAILWAY_PROJECT_ID:'5d695e45-30fe-4b08-b0d0-0b0d250937eb',RAILWAY_ENVIRONMENT_ID:'e0202327-924e-4913-9a3b-6c4493b2c31b',
 LUCKY_ISOLATED_STAGING_SUPABASE_REF:ref,LUCKY_ISOLATED_STAGING_POOLER_HOST:host,LUCKY_STAGING_PILOT_MODE:'vip'};
test('archive QA requires correct isolated scope, roster, flag and 30-minute window',()=>{
 const run=p=>readReadPilot({...flags,...p},()=>now);
 assert.equal(run().admits(a),true);assert.equal(run().admits('other'),false);
 for(const k of Object.keys(flags))assert.throws(()=>run({[k]:''}),/Invalid isolated/);
 assert.throws(()=>run({LUCKY_ARCHIVE_WRITER_QA:'true'}),/Invalid isolated/);
 assert.throws(()=>run({LUCKY_FREE4_PILOT_CUTOFF_MS:String(now+31*60000)}),/Invalid isolated/);
});
test('TLS DSN requires exact separate reader login, session pooler and CA',()=>{
 const dsn='postgresql://lucky_archive_qa_reader_login.'+ref+':synthetic@'+host+':5432/postgres';
 const ca=path.join(root,'prod-ca-2021.crt'),opt=archiveReaderOptions(dsn,ca,flags);
 assert.equal(opt.connectionString,dsn);assert.equal(opt.ssl.rejectUnauthorized,true);
 for(const bad of [dsn.replace('lucky_archive_qa_reader_login','lucky_game_server_login'),
  dsn.replace(':5432',':6543'),dsn+'?sslmode=disable',dsn.replace(host,'localhost')])
  assert.throws(()=>archiveReaderOptions(bad,ca,flags));
});
test('reader queries only synthetic schema and fails closed on privilege drift',async()=>{
 const ok={isolated_reader:true,only_fixture:true,policy_ok:true};
 await verifyPilotReader({query:async()=>({rowCount:1,rows:[ok]})},'lucky_archive_qa_reader_login');
 await assert.rejects(verifyPilotReader({query:async()=>({rowCount:1,rows:[{...ok,only_fixture:false}]})},
  'lucky_archive_qa_reader_login'),/contract/);
 const start=Date.parse('2026-11-27T17:00:00Z');
 const r=await readFixtureArchive({query:async(sql,args)=>{
  assert.match(sql,/FROM lucky_archive_read_pilot\.leaderboard_archives/);assert.deepEqual(args,['vip',start]);
  return {rows:[]};
 }},{mode:'vip',startMs:start});
 assert.equal(r.status,'missing');assert.equal(r.provisional,true);
});
test('packaged UI-only data hook preserves HTML outside scripts; no game or administrative listener',()=>{
 const base=process.env.LUCKY_QA_BASE_V12_HTML;assert.ok(base,'exact baseline HTML fixture required');
 const html=fs.readFileSync(path.join(root,'railway-runtime/backend/railway/public/index.html'),'utf8');
 const strip=s=>s.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/\n\s*\n/g,'\n');
 assert.equal(strip(html),strip(fs.readFileSync(base,'utf8')));
 assert.match(html,/อันดับชั่วคราว \(ข้อมูลทดสอบ\)/);
 for(const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi))if(!/\bsrc=/.test(m[1]))new vm.Script(m[2]);
 const server=fs.readFileSync(path.join(root,'railway-runtime/backend/railway/secure-server.cjs'),'utf8');
 assert.match(server,/server.on\('upgrade',.*404 Not Found/);
 assert.doesNotMatch(server,/WebSocketServer|archivePreviousCandidate|initializeRoom|commitFencedTurn/);
});
