'use strict';
const {createHmac,timingSafeEqual}=require('node:crypto');
const {expected}=require('./startup-admission.cjs');
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const PROJECT='5d695e45-30fe-4b08-b0d0-0b0d250937eb';
const DENY=new Set(['e0202327-924e-4913-9a3b-6c4493b2c31b','e37d6eca-117c-4468-abd3-a43a1c78324a','b78b5c66-746f-4d4d-b6e0-263e9b180da0','c8076b3a-d0ff-4cfc-aba1-20b7a4990b50']);
function manifest(x,{loopback=false}={}){
 const db=expected(x),keys=['a','b','runner'];
 if(x.runtimeBase!=='ac871876e45b3885de3ee8f6719e414c5073c5b8'||x.project!==PROJECT||!/^[a-f0-9]{40}$/.test(x.releaseSha??'')||
   x.region!=='asia-southeast1-eqsg3a'||x.environmentName!=='qa-sgsoak-'+x.run.slice(0,8)||
   !UUID.test(x.environment??'')||DENY.has(x.environment)||
   !x.services||Object.keys(x.services).sort().join(',')!==keys.join(',')||
   keys.some(k=>!UUID.test(x.services[k]??'')||DENY.has(x.services[k]))||
   new Set(keys.map(k=>x.services[k])).size!==3||x.maxConnections!==100||x.maxRooms!==25||x.maxTurns!==1200||
   !Number.isSafeInteger(x.armedAt)||x.armedAt>=x.intake||x.expiry-x.armedAt>4200000)
  throw Error('SGSOAK_MANIFEST_REJECTED');
 const endpoints=x.urls?.map((value,i)=>{
  if(typeof value!=='string')throw Error('SGSOAK_TARGET_REJECTED');
  let u;try{u=new URL(value);}catch{throw Error('SGSOAK_TARGET_REJECTED');}
  const host=loopback?'127.0.0.1':'qa-sgsoak-'+['a','b'][i]+'-'+x.run.slice(0,8)+'.railway.internal';
  if(u.protocol!=='ws:'||u.hostname!==host||!u.port||u.pathname!=='/ws'||
     u.username||u.password||u.search||u.hash||u.href!==value)throw Error('SGSOAK_TARGET_REJECTED');
  return u.href;
 });
 if(endpoints?.length!==2||new Set(endpoints).size!==2)throw Error('SGSOAK_TARGET_REJECTED');
 return Object.freeze({...db,project:x.project,environment:x.environment,environmentName:x.environmentName,releaseSha:x.releaseSha,
  services:Object.freeze({...x.services}),urls:Object.freeze(endpoints),roster:Object.freeze([...x.roster]),
  armedAt:x.armedAt});
}
function platform(m,kind,env){
 if(!Object.hasOwn(m.services,kind)||
   env.RAILWAY_PROJECT_ID!==m.project||env.RAILWAY_ENVIRONMENT_ID!==m.environment||
   env.RAILWAY_ENVIRONMENT_NAME!==m.environmentName||env.RAILWAY_SERVICE_ID!==m.services[kind]||
   !UUID.test(env.RAILWAY_DEPLOYMENT_ID??'')||env.LUCKY_SGSOAK_ARM!=='approved-private-only'||
   env.RAILWAY_REPLICA_REGION!=='asia-southeast1-eqsg3a'||env.RAILWAY_GIT_COMMIT_SHA!==m.releaseSha||
   [env.RAILWAY_PUBLIC_DOMAIN,env.RAILWAY_TCP_PROXY_DOMAIN,env.RAILWAY_TCP_PROXY_PORT,env.RAILWAY_VOLUME_NAME].some(Boolean)||
   (kind!=='runner'&&(env.RAILWAY_PRIVATE_DOMAIN!==new URL(m.urls[kind==='a'?0:1]).hostname||
    env.PORT!==new URL(m.urls[kind==='a'?0:1]).port))||
   ['SUPABASE_URL','SUPABASE_PUBLISHABLE_KEY','DATABASE_URL','LUCKY_P5_SHARED_RUNTIME','LUCKY_P5_PREFLIGHT'].some(k=>env[k]!==undefined))
  throw Error('SGSOAK_PLATFORM_REJECTED');
}
function tickets(m,encoded,now=Date.now){
 if(typeof encoded!=='string'||!/^[a-f0-9]{64}$/.test(encoded))throw Error('SGSOAK_KEY_REJECTED');
 const key=Buffer.from(encoded,'hex'),uids=new Set(m.roster);
 const mac=(kind,uid,serviceSide,room=null)=>createHmac('sha256',key).update(JSON.stringify([m.run,m.environment,m.expiry,kind,uid,serviceSide,room])).digest('hex');
 function current(){const at=now();if(at<m.armedAt||at>=m.intake)throw Error('SGSOAK_WINDOW_CLOSED');}
 function side(k){if(k!=='a'&&k!=='b')throw Error('SGSOAK_TICKET_REJECTED');}
 function match(got,want){
  return typeof got==='string'&&/^[a-f0-9]{64}$/.test(got)&&timingSafeEqual(Buffer.from(got,'hex'),Buffer.from(want,'hex'));
 }
 return {
  header(k){current();side(k);return mac('upgrade','',k);},
  checkHeader(value,k){current();side(k);return match(value,mac('upgrade','',k));},
  issue(uid,k,room=null){
   current();side(k);if(!uids.has(uid)||(room!==null&&!UUID.test(room)))throw Error('SGSOAK_TICKET_REJECTED');
   return uid+'.'+mac(room===null?'join':'resume',uid,k,room);
  },
  identify(msg,k){
   current();side(k);
   const resume=msg&&Object.hasOwn(msg,'resumeRoomId'),room=resume?msg.resumeRoomId:null;
   if(msg?.type!=='join'||msg.mode!=='free'||(resume&&(typeof room!=='string'||!UUID.test(room)))||typeof msg.accessToken!=='string'||msg.accessToken.length!==101)
    throw Error('SGSOAK_TICKET_REJECTED');
   const [uid,sig]=msg.accessToken.split('.');
   if(!uids.has(uid)||!match(sig,mac(resume?'resume':'join',uid,k,room)))throw Error('SGSOAK_TICKET_REJECTED');
   return {uid};
  },
 };
}
module.exports={manifest,platform,tickets};
