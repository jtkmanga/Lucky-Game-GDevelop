// Disposable QA admission only. GitHub-hosted workflow identity, no stored runner secrets.
import {createPublicKey,verify} from 'node:crypto';
import {isIP} from 'node:net';
const issuer='https://token.actions.githubusercontent.com';
const repo='jtkmanga/Lucky-Game-GDevelop';
const ref='refs/heads/qa/runner-wan-e383';
const flow=repo+'/.github/workflows/wan-p2p.yml@'+ref;
const deny=()=>{throw Error('QA_WAN_IDENTITY');};
const b64=/^[A-Za-z0-9_-]+$/;
export function wanScope(env,serviceId){
 const present=[env.QA_WAN_RUN_SHA,env.QA_WAN_INVITES].some(Boolean);
 if(!present)return null;
 const codes=(env.QA_WAN_INVITES??'').split(',');
 if(!/^[0-9a-f]{40}$/.test(env.QA_WAN_RUN_SHA??'')||codes.length!==4||new Set(codes).size!==4||codes.some(x=>!/^[a-f0-9]{48}$/.test(x)))deny();
 return {sha:env.QA_WAN_RUN_SHA,audience:'lucky-wan:'+serviceId,codes};
}
export function boundClaims(c,policy,now){
 if(c.iss!==issuer||c.aud!==policy.audience||c.repository!==repo||c.repository_id!=='1471141836'
  ||c.ref!==ref||c.sha!==policy.sha||c.workflow_ref!==flow||c.workflow_sha!==policy.sha||c.event_name!=='push'
  ||c.runner_environment!=='github-hosted'||c.run_attempt!=='1'||!Number.isSafeInteger(c.exp)||!Number.isSafeInteger(c.iat)
  ||!Number.isSafeInteger(c.nbf)||c.exp<=now||c.iat>now+10||c.nbf>now+10||c.iat<now-300)deny();
 return true;
}
export function networkPrefix(ip){
 if(typeof ip!=='string')return null;
 if(ip.startsWith('::ffff:')&&isIP(ip.slice(7))===4)ip=ip.slice(7);
 if(isIP(ip)!==4)return null; // IPv6 skipped rather than reporting a misleading comparison.
 return ip.split('.').slice(0,3).join('.');
}
export function wanVerifier(policy,{fetcher=fetch,now=()=>Math.floor(Date.now()/1000)}={}){
 let keySet;
 return async (header)=>{
  const token=typeof header==='string'&&/^Bearer [A-Za-z0-9_.-]{80,10000}$/.test(header)?header.slice(7):null;
  if(!token)deny();
  const parts=token.split('.');
  if(parts.length!==3||!parts.every(x=>b64.test(x)))deny();
  const [h,p,s]=parts.map(x=>Buffer.from(x,'base64url'));
  const head=JSON.parse(h),claims=JSON.parse(p);
  if(head.alg!=='RS256'||typeof head.kid!=='string'||head.kid.length>100)deny();
  boundClaims(claims,policy,now());
  keySet??=(async()=>{
   const r=await fetcher(issuer+'/.well-known/jwks',{redirect:'error',signal:AbortSignal.timeout(5000)});
   if(!r.ok)deny();
   return (await r.json()).keys;
  })().catch(e=>{keySet=null;throw e;});
  const key=(await keySet)?.find(x=>x.kid===head.kid&&x.kty==='RSA'&&(!x.alg||x.alg==='RS256')&&(!x.use||x.use==='sig'));
  if(!key||!verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),createPublicKey({key,format:'jwk'}),s))deny();
  return true;
 };
}
