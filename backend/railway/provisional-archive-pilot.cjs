'use strict';
const {Pool}=require('pg');
const {poolConnectionOptions}=require('../supabase/pg-tls-config.cjs');
const {readProvisionalArchive}=require('./provisional-archive-reader.cjs');
const {createProvisionalPreviousArchiveHttp}=require('./provisional-previous-archive-http.cjs');
const LOGIN='lucky_archive_qa_reader_login', DB='tpwmcozkzlvolehozzri';
const HOST='aws-0-ap-southeast-1.pooler.supabase.com';
const path='/api/leaderboard/previous';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function readReadPilot(env,clock=Date.now){
 const roster=(env.LUCKY_FREE4_PILOT_UIDS||'').split(',');
 const cutoff=Number(env.LUCKY_FREE4_PILOT_CUTOFF_MS);
 if(env.LUCKY_PREVIOUS_ARCHIVE_QA!=='true'||env.LUCKY_FREE4_PILOT!=='true'||
    env.RAILWAY_ENVIRONMENT_NAME!=='staging'||env.RAILWAY_PROJECT_ID!=='5d695e45-30fe-4b08-b0d0-0b0d250937eb'||
    env.RAILWAY_ENVIRONMENT_ID!=='e0202327-924e-4913-9a3b-6c4493b2c31b'||
    env.LUCKY_ISOLATED_STAGING_SUPABASE_REF!==DB||env.LUCKY_ISOLATED_STAGING_POOLER_HOST!==HOST||
    env.LUCKY_STAGING_PILOT_MODE!=='vip'||roster.length!==2||new Set(roster).size!==2||
    roster.some(x=>!uuid.test(x))||!/^\d{13}$/.test(env.LUCKY_FREE4_PILOT_CUTOFF_MS||'')||
    !Number.isSafeInteger(cutoff)||cutoff<=clock()||cutoff>clock()+30*60*1000||
    ['LUCKY_ARCHIVE_WRITER_QA','LUCKY_PILOT_FREE_LEADERBOARD','LUCKY_PILOT_LUCKY_BOX_FIXTURE']
      .some(k=>env[k]!==undefined&&env[k]!=='false'))
  throw Error('Invalid isolated previous archive read pilot');
 return Object.freeze({cutoff,admits:x=>roster.includes(x)});
}

function archiveReaderOptions(connectionString,caPath,env){
 let u;
 try{u=new URL(connectionString);}catch{throw Error('Invalid archive reader DSN');}
 if(u.username!==LOGIN+'.'+DB)throw Error('Invalid archive reader login');
 // Retain the existing host, port, path, password, query and CA protections.
 const validated=new URL(u.href);
 validated.username='lucky_game_server_login.'+DB;
 const options=poolConnectionOptions(validated.href,caPath,env);
 return {...options,connectionString:u.href,max:2,statement_timeout:4000,query_timeout:5000};
}

async function verifyPilotReader(client,expected){
 if(expected!==LOGIN)throw Error('Archive pilot reader not configured');
 const r=await client.query(`SELECT current_user=$1 AND session_user=current_user
  AND NOT pg_has_role(current_user,'lucky_game_runtime','MEMBER')
  AND row_security_active('lucky_archive_read_pilot.leaderboard_archives'::regclass) AS isolated_reader,
  has_table_privilege(current_user,'lucky_archive_read_pilot.leaderboard_archives','SELECT')
  AND NOT has_any_column_privilege(current_user,'lucky_archive_read_pilot.leaderboard_archives','INSERT,UPDATE')
  AND NOT has_table_privilege(current_user,'lucky_archive_read_pilot.leaderboard_archives','DELETE,TRUNCATE')
  AND NOT has_schema_privilege(current_user,'game','USAGE')
  AND NOT has_schema_privilege(current_user,'auth','USAGE') AS only_fixture,
  EXISTS(SELECT FROM pg_policy p WHERE p.polrelid='lucky_archive_read_pilot.leaderboard_archives'::regclass
   AND p.polname='qa_read_fixtures' AND p.polcmd='r' AND p.polpermissive
   AND p.polroles=ARRAY[$1::regrole::oid] AND pg_get_expr(p.polqual,p.polrelid)='true')
  AND NOT EXISTS(SELECT FROM pg_policy p WHERE p.polrelid='lucky_archive_read_pilot.leaderboard_archives'::regclass
   AND p.polcmd IN ('r','*') AND NOT p.polpermissive) AS policy_ok`,[LOGIN]);
 if(r.rowCount!==1||!['isolated_reader','only_fixture','policy_ok'].every(k=>r.rows[0]?.[k]===true))
  throw Error('Archive pilot reader contract refused startup');
}
const SOURCE='SELECT mode,period_start_ms,period_end_ms,snapshot FROM game.leaderboard_archives WHERE mode=$1 AND period_start_ms=$2 LIMIT 2';
function readFixtureArchive(client,period){
 return readProvisionalArchive({query(sql,args){
  if(sql!==SOURCE)throw Error('Unexpected archive fixture query');
  return client.query(SOURCE.replace('game.','lucky_archive_read_pilot.'),args);
 }},period);
}
async function startPilotReader({env,profile,verifyIdentity,store,clock=Date.now}){
 const pool=new Pool(archiveReaderOptions(env.LUCKY_ARCHIVE_READER_DATABASE_URL,env.PG_SSL_ROOT_CERT_PATH,env));
 try{
  const handler=await createProvisionalPreviousArchiveHttp({archivePool:pool,expectedReaderLogin:LOGIN,store,clock,
   readerContract:{read:readFixtureArchive,verify:verifyPilotReader},
   verifyIdentity:async msg=>{
    const identity=await verifyIdentity(msg);
    return clock()<profile.cutoff&&profile.admits(identity?.uid)?identity:null;
   }});
  return {async handle(req,res){
   if(clock()>=profile.cutoff){res.writeHead(404,{'Cache-Control':'private, no-store'});res.end();return;}
   await handler(req,res);
  },close:()=>pool.end()};
 }catch(error){await pool.end();throw error;}
}
module.exports={readReadPilot,archiveReaderOptions,verifyPilotReader,readFixtureArchive,startPilotReader,path};
