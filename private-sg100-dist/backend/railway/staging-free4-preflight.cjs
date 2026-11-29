'use strict';
// Candidate preflight only. This module never creates a listener, writes a
// row, starts the shared queue, or grants the role gameplay privileges.
const {createHash,X509Certificate}=require('node:crypto');
const fs=require('node:fs');
const PROJECT='5d695e45-30fe-4b08-b0d0-0b0d250937eb';
const ENV='e0202327-924e-4913-9a3b-6c4493b2c31b';
const SERVICE='b78b5c66-746f-4d4d-b6e0-263e9b180da0';
const REF='tpwmcozkzlvolehozzri';
const POOL_HOST='aws-0-ap-southeast-1.pooler.supabase.com';
const ROLE='lucky_p5_qa_probe_login';
const TRUSTED_CA='80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA';
const MAX_MS=15*60*1000;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function reject(code){throw Object.assign(Error(code),{code});}
function rosterDigest(ids){return createHash('sha256').update([...ids].sort().join(',')).digest('hex');}
function parse(env,now=Date.now()){
 if(!Number.isSafeInteger(now))reject('P5_BAD_CLOCK');
 if(env.LUCKY_P5_PREFLIGHT===undefined||env.LUCKY_P5_PREFLIGHT==='false')return null;
 if(env.LUCKY_P5_PREFLIGHT!=='true')reject('P5_BAD_FLAG');
 if(env.RAILWAY_PROJECT_ID!==PROJECT||env.RAILWAY_ENVIRONMENT_ID!==ENV||
    env.RAILWAY_SERVICE_ID!==SERVICE||env.RAILWAY_ENVIRONMENT_NAME!=='staging')
  reject('P5_WRONG_RAILWAY_TARGET');
 if(env.SUPABASE_URL!==`https://${REF}.supabase.co`||
    !/^sb_publishable_[a-zA-Z0-9_-]{15,200}$/.test(env.SUPABASE_PUBLISHABLE_KEY??''))
  reject('P5_WRONG_AUTH_TARGET');
 if(env.DATABASE_URL||env.LUCKY_FREE4_PILOT==='true'||env.LUCKY_PREVIOUS_ARCHIVE_QA==='true'||
    env.LUCKY_ARCHIVE_WRITER_QA==='true'||env.LUCKY_P5_SHARED_RUNTIME)
  reject('P5_PROFILE_CONFLICT');
 const cutoffRaw=env.LUCKY_P5_CUTOFF_MS??'';
 if(!/^\d{13}$/.test(cutoffRaw))reject('P5_BAD_CUTOFF');
 const cutoffMs=Number(cutoffRaw);
 if(cutoffMs<=now||cutoffMs-now>MAX_MS)reject('P5_BAD_CUTOFF');
 const roster=String(env.LUCKY_P5_QA_UIDS??'').split(',');
 if(roster.length!==4||new Set(roster).size!==4||!roster.every(id=>UUID.test(id)))reject('P5_INVALID_ROSTER');
 const roomId=env.LUCKY_P5_ROOM_ID;
 const bindingId=env.LUCKY_P5_BINDING_ID;
 if(!UUID.test(roomId??'')||!UUID.test(bindingId??'')||roomId===bindingId)reject('P5_BAD_BINDING');
 let u;try{u=new URL(env.LUCKY_P5_PROBE_DATABASE_URL);}catch{reject('P5_WRONG_DATABASE_TARGET');}
 if(u.protocol!=='postgresql:'||u.hostname!==POOL_HOST||u.port!=='5432'||u.pathname!=='/postgres'||
    u.username!==`${ROLE}.${REF}`||!u.password||u.search||u.hash)
  reject('P5_WRONG_DATABASE_TARGET');
 if(typeof env.PG_SSL_ROOT_CERT_PATH!=='string'||!env.PG_SSL_ROOT_CERT_PATH)reject('P5_TLS_REQUIRED');
 const allowed=new Set(roster);
 return Object.freeze({bindingId,roomId,cutoffMs,hash:rosterDigest(roster),
  connectionString:u.href,caPath:env.PG_SSL_ROOT_CERT_PATH,
  allows(uid,mode,wall=Date.now()){return mode==='free'&&wall<cutoffMs&&allowed.has(uid);}
 });
}
function connectionOptions(profile,now=Date.now()){
 let ca,cert;
 try{ca=fs.readFileSync(profile.caPath);cert=new X509Certificate(ca);}catch{reject('P5_TLS_REQUIRED');}
 if(!cert.ca||cert.fingerprint256!==TRUSTED_CA||Date.parse(cert.validFrom)>now||Date.parse(cert.validTo)<=now)reject('P5_TLS_REQUIRED');
 return {connectionString:profile.connectionString,ssl:{ca,rejectUnauthorized:true},max:1,
  connectionTimeoutMillis:2500,statement_timeout:2500,idleTimeoutMillis:5000,
  application_name:'lucky-p5-staging-preflight'};
}
async function check(client,profile,now=Date.now()){
 if(!profile||now>=profile.cutoffMs)reject('P5_BAD_CUTOFF');
 const identity=(await client.query(`SELECT current_user AS role_name,session_user AS login_name,
   current_setting('transaction_read_only')='on' AS read_only,
   NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND
     (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)) AS limited,
   NOT EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=current_user) AS no_memberships,
   NOT has_schema_privilege(current_user,'game','USAGE') AND NOT has_schema_privilege(current_user,'auth','USAGE') AS isolated,
   has_schema_privilege(current_user,'qa_p5_scope','USAGE') AND NOT has_schema_privilege(current_user,'qa_p5_scope','CREATE') AS scope_acl,
   (SELECT array_agg(attname::text ORDER BY attname)
     FROM pg_attribute WHERE attrelid='qa_p5_scope.binding'::regclass AND attnum>0 AND NOT attisdropped
       AND has_column_privilege(current_user,attrelid,attnum,'SELECT'))
     =ARRAY['binding_id','cutoff_ms','project_ref','room_id','roster_hash']::text[] AND
   NOT has_table_privilege(current_user,'qa_p5_scope.binding','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') AND
   NOT has_any_column_privilege(current_user,'qa_p5_scope.binding','INSERT,UPDATE,REFERENCES') AS read_acl,
   (SELECT relrowsecurity AND relkind='r' FROM pg_class WHERE oid='qa_p5_scope.binding'::regclass) AS binding_rls,
   NOT has_schema_privilege(current_user,'public','CREATE') AS no_public_create`)).rows[0];
 if(!identity||identity.role_name!==ROLE||identity.login_name!==ROLE||
    ['read_only','limited','no_memberships','isolated','scope_acl','read_acl','binding_rls','no_public_create'].some(key=>identity[key]!==true))
  reject('P5_DATABASE_ROLE_DRIFT');
 const r=await client.query(`SELECT project_ref,binding_id::text,room_id::text,roster_hash,cutoff_ms::text,
   floor(extract(epoch FROM clock_timestamp())*1000)::bigint::text AS db_now_ms
   FROM qa_p5_scope.binding LIMIT 2`);
 const row=r.rows[0];
 if(r.rows.length!==1||row.project_ref!==REF||row.binding_id!==profile.bindingId||
    row.room_id!==profile.roomId||row.roster_hash!==profile.hash||row.cutoff_ms!==String(profile.cutoffMs))
  reject('P5_DATABASE_BINDING_MISMATCH');
 const dbNow=Number(row.db_now_ms);
 if(!Number.isSafeInteger(dbNow)||Math.abs(dbNow-now)>5000||dbNow>=profile.cutoffMs||profile.cutoffMs-dbNow>MAX_MS)
  reject('P5_DATABASE_CLOCK_OR_EXPIRY');
 return {status:'preflight-only',writes:false};
}
module.exports={parse,connectionOptions,check,rosterDigest,PROJECT,ENV,SERVICE,REF,POOL_HOST,ROLE,MAX_MS};
