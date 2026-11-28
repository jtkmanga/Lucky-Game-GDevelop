'use strict';
const {getPeriod}=require('../storage/score-periods.cjs');
const {v12LeaderboardRows}=require('./v12-leaderboard-rows.cjs');
const {isDeepStrictEqual}=require('node:util');
// Private call surface: caller has already authorised the user and mode.
// No score ledger fallback; no account or auth tables; never labels final.
async function readProvisionalArchive(archivePool,{mode,startMs}){
 if(!['free','vip'].includes(mode)||!Number.isSafeInteger(startMs)||startMs<0||
   !Number.isFinite(new Date(startMs).valueOf()))
  throw Error('ARCHIVE_READER_SCOPE');
 const period=getPeriod(mode,startMs);
 if(period.startMs!==startMs)throw Error('ARCHIVE_READER_SCOPE');
 const read=await archivePool.query(
  'SELECT mode,period_start_ms,period_end_ms,snapshot FROM game.leaderboard_archives WHERE mode=$1 AND period_start_ms=$2 LIMIT 2',
  [mode,startMs]);
 if(!Array.isArray(read?.rows)||read.rows.length>1)throw Error('ARCHIVE_READER_RESULT');
 if(!read.rows.length)return {status:'missing',provisional:true,period,rows:[]};
 const r=read.rows[0];
 if(r?.mode!==mode||r.period_start_ms!==String(startMs)||r.period_end_ms!==String(period.endMs)||
   !Array.isArray(r.snapshot)||r.snapshot.length>50)throw Error('ARCHIVE_READER_RESULT');
 const safe=v12LeaderboardRows({scores:r.snapshot.map(x=>x?.[3])});
 if(!isDeepStrictEqual(safe,r.snapshot)||safe.some((x,i)=>i>0&&BigInt(safe[i-1][3])<BigInt(x[3])))
  throw Error('ARCHIVE_READER_RESULT');
 return {status:'available',provisional:true,period,rows:safe};
}
async function verifyArchiveReaderRole(pool,expectedLogin){
 if(typeof expectedLogin!=='string'||!/^[_a-z][_a-z0-9]{0,62}$/.test(expectedLogin))
  throw Error('ARCHIVE_READER_IDENTITY');
 const q=await pool.query(`SELECT current_user=$1 AND session_user=current_user
  AND pg_has_role(current_user,'lucky_qa_archive_reader','USAGE')
  AND NOT pg_has_role(current_user,'lucky_qa_archive_writer','MEMBER')
  AND row_security_active('game.leaderboard_archives'::regclass) AS reader_identity,
  has_column_privilege(current_user,'game.leaderboard_archives','mode','SELECT')
  AND has_column_privilege(current_user,'game.leaderboard_archives','period_start_ms','SELECT')
  AND has_column_privilege(current_user,'game.leaderboard_archives','period_end_ms','SELECT')
  AND has_column_privilege(current_user,'game.leaderboard_archives','snapshot','SELECT')
  AND NOT has_any_column_privilege(current_user,'game.leaderboard_archives','INSERT,UPDATE')
  AND NOT has_table_privilege(current_user,'game.leaderboard_archives','DELETE,TRUNCATE')
  AS archive_only,
  NOT has_any_column_privilege(current_user,'game.players','SELECT,INSERT,UPDATE')
  AND NOT has_any_column_privilege(current_user,'game.score_events','SELECT,INSERT,UPDATE')
  AND NOT has_schema_privilege(current_user,'auth','USAGE')
  AND NOT has_function_privilege(current_user,'game.qa_archive_ranked_totals(text,bigint,bigint)','EXECUTE')
  AS separated,
  EXISTS(SELECT FROM pg_policy p WHERE p.polrelid='game.leaderboard_archives'::regclass
   AND p.polname='qa_archive_read' AND p.polcmd='r' AND p.polpermissive
   AND 'lucky_qa_archive_reader'::regrole::oid=ANY(p.polroles)
   AND pg_get_expr(p.polqual,p.polrelid)='true')
  AND NOT EXISTS(SELECT FROM pg_policy p WHERE p.polrelid='game.leaderboard_archives'::regclass
   AND p.polcmd IN ('r','*') AND NOT p.polpermissive) AS full_archive_visibility`,
  [expectedLogin]);
 const r=q?.rows?.[0];
 if(q?.rowCount!==1||r?.reader_identity!==true||r.archive_only!==true||r.separated!==true||
    r.full_archive_visibility!==true)throw Error('ARCHIVE_READER_CONTRACT');
}
module.exports={readProvisionalArchive,verifyArchiveReaderRole};
