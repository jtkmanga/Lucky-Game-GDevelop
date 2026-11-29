'use strict';

// Disposable PG17 only: loopback/SCRAM; no provider or real payments.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {randomBytes,randomInt} = require('node:crypto');
const {setTimeout: sleep} = require('node:timers/promises');
const {performance} = require('node:perf_hooks');

test('native PG17 sandbox: exact duplicate, both refund lock orders, event collision', {timeout:65000}, async t => {
  const {Client} = require('pg');
  const bin = fs.realpathSync(process.env.LUCKY_PG17_BIN);
  const env = {PATH:'/usr/bin:/bin', LC_ALL:'C'};
  const db = 'lucky_qa_item_ledger';
  const writer = 'lab_verified_fixture';
  const lookup = 'lab_receipt_lookup';
  const snapshot = 'lab_item_snapshot_fixture';
  const operator = os.userInfo().username;
  assert.match(operator,/^[a-z_][a-z0-9_-]*$/);
  function command(binary,args,input) {
    const r=spawnSync(path.join(bin,binary),args,{input,env,cwd:'/',encoding:'utf8',timeout:15000});
    assert.ifError(r.error); assert.equal(r.status,0,r.stderr);
    assert.doesNotMatch(r.stderr,/\b(?:ERROR|FATAL|PANIC):/);
    return r.stdout;
  }
  assert.match(command('postgres',['--version']),/^postgres \(PostgreSQL\) 17\./);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'lg-pay-race-'));
  const data=path.join(root,'d');
  const port=randomInt(32768,60999);
  const credentials=Object.fromEntries([operator,writer,lookup,snapshot].map(role=>[role,randomBytes(24).toString('hex')]));
  assert.match(root,/^\/[\w/.-]+$/);
  assert.equal(fs.statSync(root).mode&0o777,0o700);
  const clients=new Set();
  async function close(c) {try {await c.end();}finally {clients.delete(c);}}
  const times=[];
  let started=false;
  try {
    command('initdb',['-D',data,'-U',operator,'-A','reject','--no-locale','-E','UTF8']);
    function single(sql,target=db) {
      return command('postgres',['--single','-D',data,'-j','-c','lucky.disposable_ledger=on',target],
        sql.trim().replace(/\n[ \t]*\n/g,'\n')+'\n\n');
    }
    single('CREATE DATABASE '+db,'postgres');
    single("DO $$ BEGIN EXECUTE (SELECT 'CREATE TYPE oid_pad AS ENUM (' || string_agg(quote_literal(n::text), ',') || ')' FROM generate_series(1,3000) n); END $$; DROP TYPE oid_pad;");
    single(fs.readFileSync(path.join(__dirname,'ledger.sql'),'utf8'));
    single(Object.entries(credentials).map(([role,pw])=>`ALTER ROLE "${role}" LOGIN PASSWORD '${pw}';`).join(' '));
    const ids=['dup','settlefirst','refundfirst','clashone','clashtwo','other'];
    const uid=id=>id==='settlefirst'||id==='refundfirst'||id==='other'?'lab-uid-shared':'lab-uid-'+id;
    single("INSERT INTO lab_ledger.orders (id,uid,item,ref,amount,currency) VALUES "+
      ids.map(id=>`('lab-order-${id}','${uid(id)}','shield','lab-ref-${id}',123,'THB')`).join(',')+';');
    fs.writeFileSync(path.join(data,'pg_hba.conf'),`host ${db} ${operator},${writer},${lookup},${snapshot} 127.0.0.1/32 scram-sha-256\nlocal all all reject\n`,{mode:0o600});
    try { command('pg_ctl',['-D',data,'-l',path.join(root,'log'),'-w','-t','8','-o',
      "-h 127.0.0.1 -k '' -p "+port,'start']); } catch (error) { if(fs.existsSync(path.join(root,'log'))) t.diagnostic(fs.readFileSync(path.join(root,'log'),'utf8')); throw error; }
    started=true;
    async function open(user) {
      const c=new Client({host:'127.0.0.1',port,database:db,user,password:credentials[user],ssl:false,
        connectionTimeoutMillis:2000,query_timeout:6000,statement_timeout:5000});
      clients.add(c); await c.connect(); return c;
    }
    const observer=await open(operator);
    const a=await open(writer), b=await open(writer), snap=await open(snapshot);
    const value=async(c,sql,args)=>(await c.query(sql,args)).rows[0].outcome;
    const args=(id,name,kind='settled')=>['lab-event-'+name,'lab-order-'+id,kind,uid(id),'shield','lab-ref-'+id,123,'THB',kind==='refunded'?123:null];
    const apply=(c,x)=>value(c,'SELECT lab_ledger.apply_verified($1,$2,$3,$4,$5,$6,$7,$8,$9) AS outcome',x);
    async function receipt(x){
      const r=await open(lookup);
      try{
        await r.query('BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY');
        const out=await value(r,'SELECT lab_ledger.reconcile_verified($1,$2,$3,$4,$5,$6,$7,$8,$9) AS outcome',x);
        await r.query('COMMIT'); return out;
      } finally {await close(r);}
    }
    async function state(id){
      return (await observer.query(`SELECT o.status,g.issue_event,g.refund_event,
       (SELECT count(*)::int FROM lab_ledger.audit h WHERE h.order_id=o.id) AS receipts
       FROM lab_ledger.orders o LEFT JOIN lab_ledger.origins g ON o.id=g.order_id WHERE o.id=$1`,
        ['lab-order-'+id])).rows[0];
    }
    const flags=()=>snap.query("SELECT * FROM lab_ledger.snapshot_fixture('lab-uid-shared')").then(r=>r.rows[0]);
    for(const w of [a,b]){
      assert.equal(await value(w,'SELECT session_user AS outcome'),writer);
      await assert.rejects(w.query('SELECT * FROM lab_ledger.audit'),{code:'42501'});
    }
    assert.equal(await value(observer,"SELECT current_setting('listen_addresses') AS outcome"),'127.0.0.1');
    assert.equal(await apply(a,args('other','independent')),'paid');
    async function race(first,second,firstResult,secondResult,{code,message}={}){
      await a.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      await b.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      assert.equal(await apply(a,first),firstResult);
      const start=performance.now();
      const waiting=apply(b,second).then(result=>({result}),error=>({error}));
      const deadline=start+2400;
      let blocked=false;
      do {
        blocked=await value(observer,'SELECT $1::int=ANY(pg_blocking_pids($2::int)) AS outcome',[a.processID,b.processID]);
        if (!blocked) await sleep(15);
      } while (!blocked&&performance.now()<deadline);
      assert.ok(blocked,'losing transaction did not demonstrably block on winning transaction');
      assert.equal(await receipt(first),'absent_unknown');
      assert.equal(await receipt(second),'absent_unknown');
      const release=performance.now();
      await a.query('COMMIT');
      const got=await waiting;
      times.push(Math.ceil(performance.now()-release));
      if(code){
        assert.equal(got.error?.code,code);
        if(message) assert.match(got.error?.message??'',message);
        await b.query('ROLLBACK');
      } else {
        assert.ifError(got.error);
        assert.equal(got.result,secondResult);
        await b.query('COMMIT');
      }
      assert.equal(await receipt(first),'committed_exact');
      assert.equal(await receipt(second),code?(first[0]===second[0]?'conflict':'absent_unknown'):'committed_exact');
    }
    const check=async(id,status,receipts,issue=null,refund=null)=>{
      assert.deepEqual(await state(id),{status,receipts,issue_event:issue&&'lab-event-'+issue,refund_event:refund&&'lab-event-'+refund});
    };
    const dup=args('dup','dup');
    await race(dup,dup,'paid','duplicate');
    await check('dup','paid',1,'dup');
    await race(args('settlefirst','aissue'),args('settlefirst','arefund','refunded'),'paid','refunded');
    await check('settlefirst','refunded',2,'aissue','arefund');
    await race(args('refundfirst','brefund','refunded'),args('refundfirst','bissue'),
      'refunded',null,{code:'P0001',message:/refunded order/});
    await check('refundfirst','refunded',1);
    await race(args('clashone','clash'),args('clashtwo','clash'),'paid',null,{code:'23505'});
    await check('clashone','paid',1,'clash');
    await check('clashtwo','pending',0);
    await check('other','paid',1,'independent');
    assert.deepEqual(await flags(),{shield:true,double_win:false});
    assert.equal(await value(observer,'SELECT count(*)::int AS outcome FROM lab_ledger.audit'),6);
    assert.equal(await value(observer,'SELECT count(*)::int AS outcome FROM lab_ledger.origins'),4);
    t.diagnostic('4 races observed blocking; commit dispatch to contender result (local ms): '+times.join(', '));
  } finally {
    await Promise.allSettled([...clients].map(close));
    if(started||fs.existsSync(path.join(data,'postmaster.pid'))){
      command('pg_ctl',['-D',data,'-m','immediate','-w','-t','8','stop']);
    }
    fs.rmSync(root,{recursive:true,force:true});
  }
});
