import {generateKeyPairSync,sign} from 'node:crypto';
export const issuer='https://example.invalid/auth/v1';
export const uid='00000000-0000-4000-8000-000000000001';
export const sid='00000000-0000-4000-8000-000000000002';
export const epoch=1800000000000;
export function fixtureKey(kid='test-key'){
 const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'P-256'});
 const jwk={...publicKey.export({format:'jwk'}),kid,alg:'ES256',use:'sig'};
 const segment=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
 return {jwk,token(at=epoch,claims={},header={}){
  const iat=Math.floor(at/1000);
  const body=segment({alg:'ES256',kid,typ:'JWT',...header})+'.'+segment({iss:issuer,aud:'authenticated',role:'authenticated',
    sub:uid,session_id:sid,iat,exp:iat+3600,aal:'aal1',...claims});
  return body+'.'+sign('sha256',Buffer.from(body),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
 }};
}
