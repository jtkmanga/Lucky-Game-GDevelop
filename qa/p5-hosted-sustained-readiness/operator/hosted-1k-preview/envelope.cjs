'use strict';
const {createHmac,timingSafeEqual}=require('node:crypto');
const {expected}=require('./startup-admission.cjs');
const sides=Object.freeze(['a','b','c','d','e']);
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SHA=/^[a-f0-9]{40}$/;
const PROJECT='5d695e45-30fe-4b08-b0d0-0b0d250937eb';
const DENY=new Set(['e0202327-924e-4913-9a3b-6c4493b2c31b','e37d6eca-117c-4468-abd3-a43a1c78324a','b78b5c66-746f-4d4d-b6e0-263e9b180da0','c8076b3a-d0ff-4cfc-aba1-20b7a4990b50']);
const ROOM_COUNT=250;
function manifest(x,compiled,now=Date.now()){
 if(!x||!compiled||x.run!==compiled.run||x.runtimeBase!==compiled.runtimeBase||x.project!==PROJECT||
  !SHA.test(x.releaseSha??'')||!UUID.test(x.environment??'')||DENY.has(x.environment)||
  x.environmentName!=='qa-1k-'+x.run.slice(0,8)||x.region!=='asia-southeast1-eqsg3a'||
  !Number.isSafeInteger(x.armedAt)||!Number.isSafeInteger(x.shutdownBy)||
  x.armedAt>now||x.armedAt+900000<x.shutdownBy||x.intake>x.shutdownBy-120000||x.expiry>x.shutdownBy-1000||
  x.intake<=now+15000||x.expiry-x.intake<2000||
  x.timer!==1200||x.maxRooms!==250||x.maxSockets!==1000||x.maxLifetimeRooms!==500||x.maxReceipts!==12000||
  Object.keys(x.services??{}).sort().join(',')!=='a,b,c,d,e,runner'||
  [...Object.values(x.services),x.environment].some(k=>!UUID.test(k)||DENY.has(k))||
  new Set([...Object.values(x.services),x.environment]).size!==7||
  typeof x.urls!=='object'||Object.keys(x.urls).sort().join(',')!=='a,b,c,d,e')
  throw Error('PILOT_MANIFEST_REFUSED');
 const startup=expected(x);
 if(startup.role!==compiled.role)throw Error('PILOT_COMPILE_DRIFT');
 for(const k of sides){
  const u=new URL(x.urls[k]);
  if(u.href!==x.urls[k]||u.protocol!=='ws:'||u.hostname!=='qa-1k-'+k+'-'+x.run.slice(0,8)+'.railway.internal'||
     u.port!=='8080'||u.pathname!=='/ws'||u.username||u.password||u.hash||u.search)
   throw Error('PILOT_TARGET_REFUSED');
 }
 return Object.freeze({...startup,project:x.project,environment:x.environment,releaseSha:x.releaseSha,environmentName:x.environmentName,
  services:Object.freeze({...x.services}),urls:Object.freeze({...x.urls}),roster:Object.freeze([...x.roster]),shutdownBy:x.shutdownBy,armedAt:x.armedAt});
}
function platform(m,k,e){
 if(!Object.hasOwn(m.services,k)||e.LUCKY_1K_ARM!=='private-owner-approved'||
  e.RAILWAY_PROJECT_ID!==m.project||e.RAILWAY_ENVIRONMENT_ID!==m.environment||e.RAILWAY_ENVIRONMENT_NAME!==m.environmentName||
  e.RAILWAY_SERVICE_ID!==m.services[k]||!UUID.test(e.RAILWAY_DEPLOYMENT_ID??'')||e.RAILWAY_REPLICA_REGION!=='asia-southeast1-eqsg3a'||
  e.RAILWAY_GIT_COMMIT_SHA!==m.releaseSha||
  ['RAILWAY_PUBLIC_DOMAIN','RAILWAY_TCP_PROXY_DOMAIN','RAILWAY_TCP_PROXY_PORT','RAILWAY_VOLUME_NAME','SUPABASE_URL','SUPABASE_PUBLISHABLE_KEY','DATABASE_URL','LUCKY_P5_SHARED_RUNTIME','LUCKY_P5_PREFLIGHT'].some(n=>e[n]!==undefined)||
  (k!=='runner'&&(e.PORT!=='8080'||e.RAILWAY_PRIVATE_DOMAIN!==new URL(m.urls[k]).hostname)))
  throw Error('PILOT_PLATFORM_REFUSED');
}
function tickets(m,key,now=Date.now){
 if(typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key))throw Error('PILOT_TICKET_KEY_REFUSED');
 const roster=new Set(m.roster);
 const mac=(kind,uid,side,room)=>createHmac('sha256',Buffer.from(key,'hex'))
   .update(JSON.stringify([m.run,m.environment,m.expiry,kind,uid,side,room])).digest('hex');
 const check=side=>{if(!sides.includes(side)||now()<m.armedAt||now()>=m.intake)throw Error('PILOT_TICKET_WINDOW_REFUSED');};
 const equal=(a,b)=>typeof a==='string'&&/^[a-f0-9]{64}$/.test(a)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
 function header(k){check(k);return mac('upgrade','',k,null);}
 return {header,checkHeader(v,k){return equal(v,header(k));},
  issue(uid,k,room=null){check(k);if(!roster.has(uid)||(room!==null&&!UUID.test(room)))throw Error('PILOT_TICKET_REFUSED');
   return uid+'.'+mac(room?'resume':'join',uid,k,room);},
  identify(msg,k){check(k);
   const room=Object.hasOwn(msg??{},'resumeRoomId')?msg.resumeRoomId:null;
   if(msg?.type!=='join'||msg?.mode!=='free'||(Object.hasOwn(msg??{},'resumeRoomId')&&!UUID.test(room??''))||msg.accessToken?.length!==101||typeof msg.accessToken!=='string')
    throw Error('PILOT_TICKET_REFUSED');
   const [uid,sig]=msg.accessToken.split('.');
   if(!roster.has(uid)||!equal(sig,mac(room?'resume':'join',uid,k,room)))throw Error('PILOT_TICKET_REFUSED');
   return {uid};
  }};
}
module.exports={manifest,platform,tickets,sides,ROOM_COUNT};
