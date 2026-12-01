const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const idPairs=[['RAILWAY_PROJECT_ID','QA_PROJECT_ID'],['RAILWAY_ENVIRONMENT_ID','QA_ENVIRONMENT_ID'],['RAILWAY_SERVICE_ID','QA_SERVICE_ID']];
export function pilotScope(env,now=Date.now()){
 if(env.QA_MOBILE_PILOT!=='approved-isolated')throw Error('QA_NOT_ENABLED');
 if(!/^qa-mobile-[a-z0-9]{6,20}$/.test(env.RAILWAY_ENVIRONMENT_NAME??'')||
    env.RAILWAY_SERVICE_NAME!=='lucky-mobile-qa')throw Error('QA_NOT_ISOLATED');
 if(idPairs.some(([key,expected])=>!uuid.test(env[key]??'')||env[key]!==env[expected]))throw Error('QA_SCOPE_MISMATCH');
 const domain=env.RAILWAY_PUBLIC_DOMAIN;
 if(!/^[a-z0-9][a-z0-9-]{5,72}\.up\.railway\.app$/.test(domain??''))throw Error('QA_HTTPS_SCOPE');
 const ttl=Date.parse(env.QA_EXPIRES_AT)-now,port=Number(env.PORT);
 if(!Number.isFinite(ttl)||ttl<1000||ttl>1800000||!Number.isInteger(port)||port<1024||port>65535)throw Error('QA_TIME_PORT');
 const hashes=(env.QA_SEAT_SHA256??'').split(',');
 if(hashes.length!==4||new Set(hashes).size!==4||hashes.some(x=>!/^[a-f0-9]{64}$/.test(x)))throw Error('QA_FOUR_SEATS');
 return {ttl,expires:now+ttl,port,origin:'https://'+domain,hashes,
  stun:'stun:stun.cloudflare.com:3478'};
}
