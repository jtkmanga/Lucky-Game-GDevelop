'use strict';
const {beginAwardPeriod}=require('./award-period-fence.cjs');
const {createArchiveWriterCandidate}=require('./room-lease-store.cjs');
const TARGET='tpwmcozkzlvolehozzri';
const EXPECTED_HOST='aws-0-ap-southeast-1.pooler.supabase.com';
function requireArchiveWriterQaProfile(env,pilot){
 if(env.LUCKY_ARCHIVE_WRITER_QA!=='true'||env.RAILWAY_ENVIRONMENT_NAME!=='staging'||
    env.RAILWAY_PROJECT_ID!=='5d695e45-30fe-4b08-b0d0-0b0d250937eb'||
    env.RAILWAY_ENVIRONMENT_ID!=='e0202327-924e-4913-9a3b-6c4493b2c31b'||
    env.LUCKY_ISOLATED_STAGING_SUPABASE_REF!==TARGET||
    env.LUCKY_ISOLATED_STAGING_POOLER_HOST!==EXPECTED_HOST||pilot?.mode!=='vip'||
    !Number.isSafeInteger(pilot.cutoffMs)||pilot.cutoffMs<=Date.now())
  throw Error('Archive writer requires the active bounded isolated Staging profile');
}
const CATALOG=`SELECT EXISTS(
 SELECT FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_proc f ON f.oid=t.tgfoid
 WHERE t.tgrelid='game.score_events'::regclass AND t.tgname='require_score_period'
 AND t.tgenabled='A' AND t.tgtype=7 AND NOT t.tgisinternal AND t.tgqual IS NULL
 AND t.tgnargs=0 AND f.oid='game.require_score_period_fence()'::regprocedure
 AND NOT f.prosecdef AND f.proconfig @> ARRAY['search_path=pg_catalog, pg_temp']
 AND md5(f.prosrc)='872be6b276b18ffa8cff715621bda087'
 ) AS guard,
 EXISTS(
 SELECT FROM pg_catalog.pg_proc f JOIN pg_catalog.pg_roles r ON r.oid=f.proowner
 WHERE f.oid='game.award_period_is_open(text,bigint,bigint)'::regprocedure
 AND f.prosecdef AND f.provolatile='v'
 AND f.proconfig @> ARRAY['search_path=pg_catalog, pg_temp','row_security=on']
 AND md5(f.prosrc)='7335b5b32b58f84b8e870aadee424d48'
 AND r.rolname='lucky_archive_period_probe' AND NOT r.rolcanlogin
 AND NOT r.rolsuper AND NOT r.rolbypassrls
 ) AS predicate,
 current_user='lucky_game_server_login' AND session_user=current_user AS gameplay_login,
 NOT has_any_column_privilege(current_user,'game.leaderboard_archives','SELECT,INSERT,UPDATE')
 AND NOT has_table_privilege(current_user,'game.leaderboard_archives','DELETE,TRUNCATE')
 AS archive_privileges_separated`;

async function proveMode(pool,mode){
 const client=await pool.connect();
 try{
  const pid=async()=>{
   const r=await client.query('SELECT pg_backend_pid() AS pid, current_user=session_user AS same_role');
   if(r.rowCount!==1||!Number.isInteger(r.rows[0]?.pid)||r.rows[0]?.same_role!==true)
    throw Error('Archive writer session identity unavailable');
   return r.rows[0].pid;
  };
  const before=await pid();
  // Uses the exact writer's shared advisory lock, I→T and predicate path.
  await beginAwardPeriod(client,mode);
  if(await pid()!==before)throw Error('Archive writer changed backend in transaction');
  const undo=await client.query('ROLLBACK');
  if(undo.command!=='ROLLBACK'||client.getTransactionStatus()!=='I'||await pid()!==before)
   throw Error('Archive writer changed backend across rollback');
  return before;
 }finally{
  // Destroy physical checkout to end its session-level lock on every path.
  client.release(true);
 }
}

async function assertArchiveWriterStartup(pool){
 const p=await pool.query(CATALOG);
 const r=p.rows[0];
 if(p.rowCount!==1||r?.guard!==true||r.predicate!==true||
    r.gameplay_login!==true||r.archive_privileges_separated!==true)
  throw Error('Archive writer database contract could not be verified');
 const results=await Promise.allSettled(['free','vip'].map(mode=>proveMode(pool,mode)));
 const failed=results.find(x=>x.status==='rejected');
 if(failed)throw failed.reason;
 if(results[0].value===results[1].value)throw Error('Archive probes did not use distinct backends');
}

function createArchiveFencedLeaseStore(pool,pilot){
 const leases=createArchiveWriterCandidate(pool,pilot);
 return {...leases,assertStartup:()=>assertArchiveWriterStartup(pool)};
}
module.exports={requireArchiveWriterQaProfile,createArchiveFencedLeaseStore,assertArchiveWriterStartup};
