'use strict';
// Pure gate for the prospective private 100/25 package. No network, secret
// discovery, credential creation, privilege changes or fallback endpoint.
const DB='tpwmcozkzlvolehozzri';
const HOST='aws-0-ap-southeast-1.pooler.supabase.com';
const ROLE=/^lg_p5p_[a-f0-9]{24}$/;
const SQL=String.raw`SELECT current_user::text AS role, session_user::text AS login,
  current_setting('server_version_num')::int AS version_num,
  current_setting('max_prepared_transactions')::int AS prepared_transactions,
  floor(extract(epoch FROM clock_timestamp())*1000)::bigint::text AS db_now_ms,
  (SELECT setting::int FROM pg_settings WHERE name='transaction_timeout' AND unit='ms') AS transaction_timeout_ms,
  (SELECT source FROM pg_settings WHERE name='transaction_timeout') AS timer_source,
  EXISTS (SELECT FROM pg_roles WHERE rolname=current_user AND rolcanlogin AND
     NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls) AND
     rolvaliduntil IS NOT NULL AND isfinite(rolvaliduntil) AND rolvaliduntil>clock_timestamp()) AS scoped_role_live,
  NOT EXISTS (SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=current_user) AS no_role_memberships,
  NOT EXISTS (SELECT FROM pg_namespace WHERE nspname IN ('game','auth','qa_durable_match','qa_roll_relay') AND
     has_schema_privilege(current_user,oid,'USAGE,CREATE')) AS legacy_denied`;
function plan({dsn,role,caPem}){
 if(!ROLE.test(role??'')||typeof dsn!=='string'||typeof caPem!=='string'||!caPem.includes('-----BEGIN CERTIFICATE-----'))
  throw Error('INVALID_POOLER_PLAN');
 let u;
 try{u=new URL(dsn);}catch{throw Error('INVALID_POOLER_DSN');}
 if(u.protocol!=='postgresql:'||u.hostname!==HOST||u.port!=='5432'||u.pathname!=='/postgres'||
    u.username!==role+'.'+DB||!u.password||u.hash||u.search)
  throw Error('WRONG_SESSION_POOLER');
 // Explicit TLS, no connection-string sslmode overrides. Keep secrets local.
 let password;
 try{password=decodeURIComponent(u.password);}catch{throw Error('INVALID_POOLER_DSN');}
 return Object.freeze({role,dbRef:DB,params:{host:HOST,port:5432,database:'postgres',
  user:u.username,password,ssl:{ca:caPem,servername:HOST,rejectUnauthorized:true},
  connectionTimeoutMillis:3000,statement_timeout:1500,application_name:'lucky-p5p-preflight'}});
}
function verify(p,rows,{authorizedPeer,expectedTimerMs,now=Date.now(),observedAfter=now,expectedMarker}={}){
 const r=Array.isArray(rows)&&rows.length===1?rows[0]:null;
 if(p?.dbRef!==DB||!ROLE.test(p?.role??'')||authorizedPeer!==true||!r||
   r.role!==p.role||r.login!==p.role||r.scoped_role_live!==true||
   r.no_role_memberships!==true||r.legacy_denied!==true||
   !Number.isInteger(r.version_num)||r.version_num<170000||r.prepared_transactions!==0||
   !Number.isSafeInteger(expectedTimerMs)||expectedTimerMs<200||
   r.transaction_timeout_ms!==expectedTimerMs||!['database user','user'].includes(r.timer_source)||
   !Number.isSafeInteger(now)||!Number.isSafeInteger(observedAfter)||observedAfter<now||observedAfter-now>5000||
   !/^\d{13}$/.test(r.db_now_ms)||Number(r.db_now_ms)<now-5000||Number(r.db_now_ms)>observedAfter+5000||
   expectedMarker?.dbRef!==DB||expectedMarker?.role!==p.role||
   !Number.isSafeInteger(expectedMarker.intakeStopMs)||!Number.isSafeInteger(expectedMarker.expiryMs)||
   expectedMarker.intakeStopMs<=observedAfter||expectedMarker.expiryMs-expectedMarker.intakeStopMs<expectedTimerMs+800)
  throw Error('POOLER_READBACK_NOT_VERIFIED');
 return {scopeVerified:true,pgMajor:Math.floor(r.version_num/10000),transactionTimeoutMs:expectedTimerMs};
}
module.exports={plan,verify,SQL};
