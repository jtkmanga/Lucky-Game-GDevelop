'use strict';
// QA only. This test cannot address a hosted database.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const {randomBytes,randomInt,createHash}=require('node:crypto');
const {Client,Pool}=require('pg');
const pins=require('./source-pins.json');

const database='lucky_qa_admin',operator='fixture_admin_bootstrap',reader='fixture_room_count_login';
const uid=n=>'f2000000-0000-4000-8000-'+String(n).padStart(12,'0');
const h=s=>createHash('sha1').update('blob '+s.length+'\0').update(s).digest('hex');

test('pooled Admin reader distinguishes empty, denied and incomplete policy; counts stored rooms, not presence',
 {timeout:45000},async t=>{
 const bin=fs.realpathSync(process.env.LUCKY_PG17_BIN);
 const checkout=fs.realpathSync(process.env.LUCKY_ADMIN_COUNTS_CHECKOUT);
 const sources=new Map();
 for(const [file,sha] of Object.entries(pins)){
   const b=fs.readFileSync(path.join(checkout,file)); assert.equal(h(b),sha,file); sources.set(file,b);
 }
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'lg-admin-vis-'));
 const data=path.join(root,'d'),port=randomInt(32768,60999);
 const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
 const pass=Object.fromEntries([operator,reader].map(role=>[role,randomBytes(24).toString('hex')]));
 const opts=user=>({user,password:pass[user],host:'127.0.0.1',port,database,ssl:false,
   max:1,connectionTimeoutMillis:1500,statement_timeout:1500});
 let observer,pool;
 function local(binary,args,{input,cwd='/'}={}){
   const r=spawnSync(binary,args,{cwd,input,env,encoding:'utf8',timeout:12000});
   assert.ifError(r.error); assert.equal(r.status,0,r.stderr);
   assert.doesNotMatch(r.stderr,/\b(?:ERROR|FATAL|PANIC):/); return r.stdout;
 }
 const cmd=(binary,args,input)=>local(path.join(bin,binary),args,{input});
 const offline=(sql,db=database)=>cmd('postgres',['--single','-D',data,'-j','-c','lucky.disposable_admin_qa=on',db],
   sql.trim().replace(/\n[ \t]*\n/g,'\n')+'\n\n');
 const backendDir=path.join(root,'app');
 function copyRuntime(to){
   for(const [file,bytes] of sources)if(file.endsWith('.cjs')){
     const target=path.join(to,file); fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,bytes);
   }
 }
 try{
   assert.match(cmd('postgres',['--version']),/^postgres \(PostgreSQL\) 17\./);
   copyRuntime(backendDir); copyRuntime(path.join(root,'baseline'));
   local('git',['apply',path.join(__dirname,'count-visibility.patch')],{cwd:backendDir});
   const from=to=>require(path.join(to,'backend/admin/pooled-room-counts.cjs')).createPooledAdminRoomCounts;
   const base=from(path.join(root,'baseline')),candidate=from(backendDir);
   cmd('initdb',['-D',data,'-U',operator,'-A','reject','--no-locale','-E','UTF8']);
   offline('CREATE DATABASE '+database,'postgres');
   offline(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    DO $$ DECLARE probe oid; BEGIN
      FOR n IN 1..10000 LOOP
        CREATE TABLE public.oid_probe(id int);
        probe := 'public.oid_probe'::regclass::oid;
        DROP TABLE public.oid_probe;
        IF probe >= 16384 THEN RETURN; END IF;
      END LOOP;
      RAISE EXCEPTION 'Expected ordinary PostgreSQL OIDs';
    END $$;`);
   for(const f of ['001_game_private_schema.sql','002_room_lease_draft.sql','003_turn_receipts_draft.sql',
      '004_railway_runtime_access_PROPOSAL.sql','005_restricted_login_no_password.sql'])
     offline(sources.get('backend/supabase/'+f).toString('utf8'));
   for(const s of ['roles','operator'])offline(sources.get('backend/admin/proposals/room-count-'+s+'.sql').toString('utf8'));
   offline(`ALTER ROLE ${operator} PASSWORD '${pass[operator]}';
    CREATE ROLE ${reader} LOGIN NOINHERIT NOBYPASSRLS PASSWORD '${pass[reader]}';
    GRANT lucky_count_reader TO ${reader} WITH SET TRUE, INHERIT FALSE;
    INSERT INTO auth.users VALUES ('${uid(1)}');
    INSERT INTO game.room_count_grants VALUES ('${uid(1)}');`);
   fs.writeFileSync(path.join(data,'pg_hba.conf'),`host ${database} ${operator},${reader} 127.0.0.1/32 scram-sha-256\nlocal all all reject\n`);
   try{cmd('pg_ctl',['-D',data,'-l',path.join(root,'log'),'-w','-t','8','-o',"-h 127.0.0.1 -k '' -p "+port,'start']);}
   catch(e){if(fs.existsSync(path.join(root,'log')))t.diagnostic(fs.readFileSync(path.join(root,'log'),'utf8'));throw e;}
   observer=new Client(opts(operator));await observer.connect();pool=new Pool(opts(reader));
   const settings={readerPool:pool,readerLogin:reader,connectionMode:'verified-direct',
       verifyIdentity:async ({accessToken})=>accessToken==='verified-fixture'?{uid:uid(1)}:null};
   const read=candidate(settings),readBaseline=base(settings),msg={accessToken:'verified-fixture'};
   const query=(sql,params)=>observer.query(sql,params);
   assert.deepEqual(await read(msg),[]); // truly empty
   const roster=[
     [21,'free','playing','live'],[22,'free','playing','expired'],[23,'free','playing','released'],
     [24,'free','finished','released'],[25,'vip','playing','live'],[26,'vip','closed','released']
   ];
   for(const [n,mode,status,lease] of roster)
     await query(`INSERT INTO game.rooms(room_id,mode,seats,game_state,status,deadline_ms,lease_owner,lease_epoch,lease_until)
      VALUES($1,$2,$3::jsonb,'{}'::jsonb,$4,$5,$6,1,
        CASE WHEN $7='released' THEN NULL ELSE clock_timestamp()+
          (CASE WHEN $7='live' THEN interval '1 hour' ELSE interval '-1 hour' END) END)`,
      [uid(n),mode,JSON.stringify(Array.from({length:mode==='free'?4:2},(_,i)=>({uid:uid(100+i)}))),
       status,status==='playing'?Date.now()+20000:null,lease==='released'?null:uid(2),lease]);
   const expected=[
     {mode:'free',status:'finished',count:'1'},{mode:'free',status:'playing',count:'3'},
     {mode:'vip',status:'closed',count:'1'},{mode:'vip',status:'playing',count:'1'}
   ];
   assert.deepEqual(await read(msg),expected);
   await query("CREATE POLICY qa_unrelated ON game.rooms FOR SELECT TO anon USING (false)");
   assert.deepEqual(await read(msg),expected);
   await query("ALTER POLICY read_count_groups ON game.rooms USING (mode='free')");
   assert.deepEqual(await readBaseline(msg),expected.slice(0,2));
   await assert.rejects(read(msg),/ROOM_COUNTS_UNAVAILABLE/);
   await query('ALTER POLICY read_count_groups ON game.rooms USING (true)');
   await query("CREATE POLICY qa_restrict_public ON game.rooms AS RESTRICTIVE FOR SELECT TO PUBLIC USING (status <> 'finished')");
   await assert.rejects(read(msg),/ROOM_COUNTS_UNAVAILABLE/);
   await query('DROP POLICY qa_restrict_public ON game.rooms');
   await query('DROP POLICY read_count_groups ON game.rooms');
   assert.deepEqual(await readBaseline(msg),[]);
   await assert.rejects(read(msg),/ROOM_COUNTS_UNAVAILABLE/);
   await query('DELETE FROM game.room_count_grants WHERE uid=$1',[uid(1)]);
   await assert.rejects(read(msg),/ADMIN_ACCESS_DENIED/); // denial while visibility contract is broken
   await query('CREATE POLICY read_count_groups ON game.rooms FOR SELECT TO lucky_count_reader USING (true)');
   await assert.rejects(read(msg),/ADMIN_ACCESS_DENIED/);
   await query('INSERT INTO game.room_count_grants VALUES ($1)',[uid(1)]);
   assert.deepEqual(await read(msg),expected);
   t.diagnostic('true zero; six stored rooms including live/expired/released; three policy failures detected; revoked grant denied');
 }finally{
   await Promise.allSettled([observer?.end(),pool?.end()]);
   if(fs.existsSync(path.join(data,'postmaster.pid')))cmd('pg_ctl',['-D',data,'-m','immediate','-w','-t','8','stop']);
   fs.rmSync(root,{recursive:true,force:true});
 }
});
