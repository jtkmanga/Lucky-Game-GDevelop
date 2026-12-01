import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {boundClaims,networkPrefix,wanVerifier} from './wan-identity.mjs';
const p={audience:'lucky-wan:test',sha:'1'.repeat(40)},now=100000;
const claims={iss:'https://token.actions.githubusercontent.com',aud:p.audience,repository:'jtkmanga/Lucky-Game-GDevelop',repository_id:'1471141836',
 ref:'refs/heads/qa/runner-wan-e383',sha:p.sha,workflow_sha:p.sha,
 workflow_ref:'jtkmanga/Lucky-Game-GDevelop/.github/workflows/wan-p2p.yml@refs/heads/qa/runner-wan-e383',
 event_name:'push',runner_environment:'github-hosted',run_attempt:'1',exp:now+50,iat:now-10,nbf:now-20};
test('selected repo, exact workflow SHA, audience, hosted runner and token freshness are all required',()=>{
 assert.equal(boundClaims(claims,p,now),true);
 for(const k of Object.keys(claims))assert.throws(()=>boundClaims({...claims,[k]:undefined},p,now),/QA_WAN_IDENTITY/);
 assert.throws(()=>boundClaims({...claims,exp:now-1},p,now),/QA_WAN_IDENTITY/);
});
test('verifies exact signed token, not just matching claims',async()=>{
 const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
 const b=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
 const body=b({alg:'RS256',kid:'test'})+'.'+b(claims);
 const token='Bearer '+body+'.'+sign('RSA-SHA256',Buffer.from(body),privateKey).toString('base64url');
 const v=wanVerifier(p,{now:()=>now,fetcher:async url=>{
  assert.equal(url,'https://token.actions.githubusercontent.com/.well-known/jwks');
  return {ok:true,json:async()=>({keys:[{...publicKey.export({format:'jwk'}),kid:'test',alg:'RS256',use:'sig'}]})};
 }});
 assert.equal(await v(token),true);
 const [h,payload,sig]=token.split('.');
 const bytes=Buffer.from(sig,'base64url');bytes[0]^=1;
 await assert.rejects(v(h+'.'+payload+'.'+bytes.toString('base64url')),/QA_WAN_IDENTITY/);
});
test('normalizes documented edge IPv4 only; never guesses for missing or IPv6',()=>{
 assert.equal(networkPrefix('::ffff:192.0.2.9'),'192.0.2');
 assert.equal(networkPrefix('192.0.2.234'),'192.0.2');
 assert.equal(networkPrefix('192.0.3.4, 192.0.1.4'),null);
 assert.equal(networkPrefix('2001:db8::7'),null);
});
