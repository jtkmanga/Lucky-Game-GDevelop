import assert from 'node:assert/strict';
import {test} from 'node:test';
import {pilotScope} from './pilot-scope.mjs';
const now=1750000000000, project='00000000-0000-0000-0000-000000000001',environment='00000000-0000-0000-0000-000000000002',service='00000000-0000-0000-0000-000000000003';
const e={QA_MOBILE_PILOT:'approved-isolated',RAILWAY_ENVIRONMENT_NAME:'qa-mobile-fixture',RAILWAY_SERVICE_NAME:'lucky-mobile-qa',
 RAILWAY_PROJECT_ID:project,QA_PROJECT_ID:project,RAILWAY_ENVIRONMENT_ID:environment,QA_ENVIRONMENT_ID:environment,
 RAILWAY_SERVICE_ID:service,QA_SERVICE_ID:service,RAILWAY_PUBLIC_DOMAIN:'lucky-mobile-qa-fixture.up.railway.app',
 QA_EXPIRES_AT:new Date(now+600000).toISOString(),PORT:'8080',QA_SEAT_SHA256:['1','2','3','4'].map(x=>x.repeat(64)).join(',')};
test('fail closed by default and for staging or production',()=>{
 assert.throws(()=>pilotScope({},now),/QA_NOT_ENABLED/);
 assert.throws(()=>pilotScope({...e,RAILWAY_ENVIRONMENT_NAME:'production'},now),/QA_NOT_ISOLATED/);
 assert.throws(()=>pilotScope({...e,RAILWAY_ENVIRONMENT_NAME:'staging'},now),/QA_NOT_ISOLATED/);
});
test('bind project environment and service together',()=>assert.throws(()=>pilotScope({...e,QA_ENVIRONMENT_ID:service},now),/QA_SCOPE_MISMATCH/));
test('reject stale or overlong windows',()=>{
 for(const t of [now-1,now+1800001])assert.throws(()=>pilotScope({...e,QA_EXPIRES_AT:new Date(t).toISOString()},now),/QA_TIME_PORT/);
});
test('reject non-Railway origins and repeated invitation hashes',()=>{
 assert.throws(()=>pilotScope({...e,RAILWAY_PUBLIC_DOMAIN:'example.test'},now),/QA_HTTPS_SCOPE/);
 assert.throws(()=>pilotScope({...e,QA_SEAT_SHA256:['a','b','c','c'].map(x=>x.repeat(64)).join(',')},now),/QA_FOUR_SEATS/);
});
test('allowed scope enables only the chosen STUN endpoint',()=>{
 const s=pilotScope(e,now);assert.equal(s.hashes.length,4);assert.equal(s.ttl,600000);assert.equal(s.stun,'stun:stun.cloudflare.com:3478');
});
