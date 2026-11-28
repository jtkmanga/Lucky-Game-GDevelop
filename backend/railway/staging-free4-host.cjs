'use strict';
const {parse,connectionOptions,REF,POOL_HOST}=require('./staging-free4-preflight.cjs');
const {scopeConfig,writerRoleForBinding}=require('./staging-free4-scope.cjs');
function err(code){throw Object.assign(Error(code),{code});}
function readHosted(env=process.env,now=Date.now()){
 const flag=env.LUCKY_P5_SHARED_RUNTIME;
 if(flag===undefined||flag==='false')return null;
 if(flag!=='true'||env.LUCKY_P5_PREFLIGHT&&env.LUCKY_P5_PREFLIGHT!=='false'||
    env.LUCKY_P5_PROBE_DATABASE_URL||env.DATABASE_URL)
  err('P5_HOST_PROFILE_CONFLICT');
 let u;try{u=new URL(env.LUCKY_P5_WRITER_DATABASE_URL);}catch{err('P5_HOST_WRITER_TARGET');}
 if(u.protocol!=='postgresql:'||u.hostname!==POOL_HOST||u.port!=='5432'||u.pathname!=='/postgres'||
    u.username!==`${writerRoleForBinding(env.LUCKY_P5_BINDING_ID)}.${REF}`||!u.password||u.search||u.hash)
  err('P5_HOST_WRITER_TARGET');
 // Reuse the preflight's exact target/roster/cutoff validator. Only validate
 // URL shape in this adapter; no probe role is opened or used for gameplay.
 const validationURL=new URL(u.href);
 validationURL.username=`lucky_p5_qa_probe_login.${REF}`;
 const checked=parse({...env,LUCKY_P5_SHARED_RUNTIME:undefined,LUCKY_P5_PREFLIGHT:'true',
  LUCKY_P5_PROBE_DATABASE_URL:validationURL.href},now);
 const scope=scopeConfig({bindingId:checked.bindingId,roomId:checked.roomId,cutoffMs:checked.cutoffMs,
  roster:env.LUCKY_P5_QA_UIDS.split(',')},now,{freshWriter:true});
 return Object.freeze({scope,origin:env.SUPABASE_URL,key:env.SUPABASE_PUBLISHABLE_KEY,
  poolOptions(){return {...connectionOptions({...checked,connectionString:u.href},Date.now()),
   max:4,application_name:'lucky-p5-hosted-writer'};}});
}
async function authenticate(host,msg,{fetcher=fetch,now=Date.now}={}){
 if(now()>=host.scope.cutoffMs||typeof msg?.accessToken!=='string'||
    !/^[A-Za-z0-9._-]{40,16000}$/.test(msg.accessToken))err('P5_HOST_AUTH_REQUIRED');
 const r=await fetcher(host.origin+'/auth/v1/user',{method:'GET',redirect:'error',
  headers:{apikey:host.key,authorization:'Bearer '+msg.accessToken},signal:AbortSignal.timeout(3500)});
 if(!r.ok)err('P5_HOST_AUTH_REQUIRED');
 const user=await r.json();
 // Auth must vouch for this UID. app_metadata.provider describes the first
 // provider, not how the current token was issued; additionally require only
 // a Google identity and no non-Google linked identities for this pilot.
 const ids=user?.identities;
 if(user?.aud!=='authenticated'||user.is_anonymous!==false||!user.email_confirmed_at||
    user.app_metadata?.provider!=='google'||!Array.isArray(ids)||ids.length!==1||
    ids[0]?.provider!=='google'||ids[0]?.user_id!==user.id||
    !host.scope.allows(user.id,'free',now()))err('P5_HOST_QA_DENIED');
 return {uid:user.id};
}
module.exports={readHosted,authenticate};
