'use strict';
const {createHash}=require('node:crypto');
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const REF='tpwmcozkzlvolehozzri';
const SQL=`SELECT m.run_id::text,m.project_ref,m.writer::text,m.roster_hash,m.player_limit,m.room_limit,
 floor(extract(epoch FROM m.intake_stop)*1000)::bigint::text AS intake_ms,
 floor(extract(epoch FROM m.expiry)*1000)::bigint::text AS expiry_ms,
 floor(extract(epoch FROM clock_timestamp())*1000)::bigint::text AS db_now_ms,
 m.expiry=r.rolvaliduntil AS expiry_matches_role,
 r.rolcanlogin AND NOT (r.rolinherit OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls) AS restricted,
 r.rolname=session_user AND r.rolname=current_user AS exact_session,
 NOT EXISTS(SELECT FROM pg_auth_members WHERE member=r.oid) AS standalone,
 NOT EXISTS(SELECT FROM pg_namespace WHERE nspname IN ('game','auth','qa_durable_match','qa_roll_relay') AND
  has_schema_privilege(current_user,oid,'USAGE,CREATE')) AS legacy_denied,
 NOT has_table_privilege(current_user,'lg_p5p_scope.marker','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER') AS marker_readonly,
 (has_table_privilege(current_user,'lg_p5p_game.score_events','SELECT') AND
 has_table_privilege(current_user,'lg_p5p_game.score_events','INSERT') AND
 NOT has_table_privilege(current_user,'lg_p5p_game.score_events','UPDATE,DELETE,TRUNCATE')) AS scoped_scores,
 (SELECT setting::int FROM pg_settings WHERE name='transaction_timeout' AND unit='ms') AS timer_ms,
 (SELECT source FROM pg_settings WHERE name='transaction_timeout') AS timer_source,
 current_setting('max_prepared_transactions')::int AS prepared,
 current_setting('server_version_num')::int AS pg_number
 FROM lg_p5p_scope.marker m JOIN pg_roles r ON r.rolname=m.writer`;
function expected(p){
 if(!p||!UUID.test(p.run??'')||p.ref!==REF||!Array.isArray(p.roster)||
    p.roster.length!==100||p.roster.some(x=>!UUID.test(x))||new Set(p.roster).size!==100||
    !Number.isSafeInteger(p.intake)||!Number.isSafeInteger(p.expiry)||
    !Number.isSafeInteger(p.timer)||p.timer<200||p.timer>10000||
    p.expiry-p.intake<p.timer+800)throw Error('SGSOAK_STARTUP_PLAN_REJECTED');
 return Object.freeze({run:p.run,ref:p.ref,role:'lg_p5p_'+p.run.replaceAll('-','').slice(0,24),
  digest:createHash('sha256').update(p.roster.toSorted().join(',')).digest('hex'),
  intake:p.intake,expiry:p.expiry,timer:p.timer});
}
function verify(p,rows,before,after){
 const r=Array.isArray(rows)&&rows.length===1?rows[0]:null;
 const ms=typeof r?.db_now_ms==='string'&&/^\d{13}$/.test(r.db_now_ms)?Number(r.db_now_ms):NaN;
 if(!r||r.run_id!==p.run||r.project_ref!==p.ref||r.writer!==p.role||r.roster_hash!==p.digest||
    r.player_limit!==100||r.room_limit!==25||r.intake_ms!==String(p.intake)||r.expiry_ms!==String(p.expiry)||
    ['expiry_matches_role','restricted','exact_session','standalone','legacy_denied','marker_readonly','scoped_scores'].some(k=>r[k]!==true)||
    !Number.isInteger(r.pg_number)||r.pg_number<170000||r.prepared!==0||r.timer_ms!==p.timer||
    !['database user','user'].includes(r.timer_source)||!Number.isSafeInteger(before)||
    !Number.isSafeInteger(after)||after<before||after-before>3000||
    !Number.isSafeInteger(ms)||ms<before-3000||ms>after+3000||Math.max(ms,after)>=p.intake)
  throw Error('SGSOAK_STARTUP_READBACK_REJECTED');
 return {scopeVerified:true,players:100,rooms:25};
}
async function proveStartup(client,raw,clock=Date.now){
 const p=expected(raw),before=clock();
 let row;
 try{row=(await client.query(SQL)).rows;}catch{throw Error('SGSOAK_STARTUP_QUERY_FAILED');}
 return verify(p,row,before,clock());
}
module.exports={proveStartup,expected,verify,SQL};
