// Requires a fresh disposable local PG17 database. Refuses non-loopback.
const {test,after,before}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'); const path=require('node:path');
const {Pool}=require('pg');
const u=new URL(process.env.LUCKY_QA_DATABASE_URL);
assert.equal(u.hostname,'127.0.0.1'); assert.equal(u.pathname,'/lucky_queue_qa');
const pool=new Pool({connectionString:u.toString(),max:4});
const f='qa_shared_matchmaking.';
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
async function reg(c,n,mode,g=n){return (await c.query('select '+f+'register($1,$2,$3) as v',[uuid(n),mode,uuid(g)])).rows[0].v;}
async function reserve(c,mode,n){return (await c.query('select '+f+'reserve($1,$2) as v',[mode,uuid(n)])).rows[0].v;}
async function cancel(c,n,g=n){return (await c.query('select '+f+'cancel($1,$2) as v',[uuid(n),uuid(g)])).rows[0].v;}
async function contents(batch){return (await pool.query('select uid from '+f+'assignments where batch=$1 order by seat',[uuid(batch)])).rows.map(r=>r.uid);}
before(async()=>{const v=await pool.query('show server_version_num');assert.equal(Math.floor(Number(v.rows[0].server_version_num)/10000),17);await pool.query(fs.readFileSync(path.join(__dirname,'queue.sql'),'utf8'));});
after(()=>pool.end());
test('two live worker connections share Free 2+2; race makes one batch; same batch replay is idempotent', async()=>{
 const a=await pool.connect(),b=await pool.connect();
 try{
  await reg(a,1,'free'); await reg(b,2,'free');
  assert.equal(await reserve(a,'free',100),null);
  await reg(a,3,'free'); await reg(b,4,'free');
  const [x,y]=await Promise.all([reserve(a,'free',100),reserve(b,'free',101)]);
  assert.equal(Number(x!==null)+Number(y!==null),1);
  const win=x===uuid(100)?100:101;
  assert.equal(await reserve(b,'free',win),uuid(win));
  assert.deepEqual(await contents(win),[1,2,3,4].map(uuid));
  assert.equal(await cancel(a,1),false);
  assert.equal(await reg(b,1,'vip'), 'assigned');
  await assert.rejects(reserve(b,'vip',win),/reservation mode mismatch/);
 }finally{a.release();b.release();}
});
test('stale cancellation cannot remove replacement; mode move prevents crossing; expired entries excluded', async()=>{
 await reg(pool,5,'vip',50); await reg(pool,5,'vip',51);
 assert.equal(await cancel(pool,5,50),false);
 await reg(pool,6,'free'); await reg(pool,6,'vip',61);
 await reg(pool,7,'vip');
 await pool.query('update '+f+'waiting set valid_until=clock_timestamp()-interval \'1 second\' where uid=$1',[uuid(7)]);
 assert.equal(await reserve(pool,'free',110),null);
 assert.equal(await reserve(pool,'vip',111),uuid(111));
 assert.deepEqual(await contents(111),[5,6].map(uuid));
 assert.equal(await reserve(pool,'vip',112),null);
 assert.equal(await cancel(pool,7),true);
});
test('a failed transaction does not consume eligible users; later safe retry assigns them once', async()=>{
 const a=await pool.connect();
 try{
  await reg(pool,8,'vip'); await reg(pool,9,'vip');
  await a.query('BEGIN'); assert.equal(await reserve(a,'vip',120),uuid(120));
  await a.query('ROLLBACK');
  assert.deepEqual(await contents(120),[]);
  assert.equal(await reserve(pool,'vip',121),uuid(121));
  assert.deepEqual(await contents(121),[8,9].map(uuid));
 }finally{a.release();}
});

test('prototype refuses a transaction snapshot that cannot observe the latest locked state', async()=>{
 const a=await pool.connect();
 try{
  await a.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
  await assert.rejects(reg(a,10,'free'),/requires read committed/);
  await a.query('ROLLBACK');
  assert.equal(await cancel(a,10),false);
 }finally{a.release();}
});
