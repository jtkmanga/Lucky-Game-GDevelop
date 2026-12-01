import {test} from 'node:test';
import assert from 'node:assert/strict';
import {keyring,gameSessions,refreshOwner} from './session.mjs';
import {epoch,uid,sid,issuer,fixtureKey} from './fixture.mjs';
test('single pinned JWKS load for concurrent sessions; no repeated identity call',async()=>{
 const k=fixtureKey();let calls=0;
 const ring=keyring({issuer,clock:()=>epoch,fetchKeys:async url=>{assert.equal(url,issuer+'/.well-known/jwks.json');calls++;return {keys:[k.jwk]};}});
 const sessions=gameSessions({keys:ring});const sockets=Array.from({length:80},()=>({readyState:1}));
 const token=k.token();await Promise.all(sockets.map(s=>sessions.bind(s,token)));
 for(const s of sockets)assert.equal(await sessions.authorize(s,'free'),uid);
 assert.equal(calls,1);
});
test('wrong issuer, audience, privilege, anonymous, signature and future token rejected',async()=>{
 const k=fixtureKey(), ring=keyring({issuer,clock:()=>epoch,fetchKeys:async()=>({keys:[k.jwk]})});
 for(const c of [{iss:'https://another.invalid/auth/v1'},{aud:'other'},{role:'service_role'},{is_anonymous:true},
   {nbf:epoch/1000+60},{iat:epoch/1000+1},{session_id:'missing'},{exp:epoch/1000-1}]){
   await assert.rejects(ring.verify(k.token(epoch,c)));
 }
 await assert.rejects(ring.verify(fixtureKey().token()));
 await assert.rejects(ring.verify(k.token(epoch,{}, {jku:'https://another.invalid/keys'})));
 await assert.rejects(ring.verify(k.token(epoch,{}, {alg:'HS256'})));
});
test('revoked key or expired key cache stops existing socket',async()=>{
 const k=fixtureKey();let now=epoch,jwks=[k.jwk],broken=false;
 const keys=keyring({issuer,clock:()=>now,ttlMs:1000,missCooldownMs:100,fetchKeys:async()=>{if(broken)throw Error('unavailable');return {keys:jwks};}});
 const sessions=gameSessions({keys}),s={readyState:1};
 await sessions.bind(s,k.token());await sessions.authorize(s,'free');
 now+=1001;broken=true;await assert.rejects(sessions.authorize(s,'free'));
 now+=1001;broken=false;jwks=[fixtureKey().jwk];
 await assert.rejects(sessions.authorize(s,'free'),/SIGNING_KEY_CHANGED/);
});
test('token expiry, renewal scope and old refresh rollback',async()=>{
 const k=fixtureKey();let now=epoch;
 const keys=keyring({issuer,clock:()=>now,fetchKeys:async()=>({keys:[k.jwk]})});
 const sessions=gameSessions({keys}),s={readyState:1};
 await sessions.bind(s,k.token());
 now+=3600001;
 await assert.rejects(sessions.authorize(s,'free'),/TOKEN_TIME/);
 await assert.rejects(sessions.rebind(s,k.token(now,{sub:sid})),/SESSION_SCOPE/);
 await assert.rejects(sessions.rebind(s,k.token(now,{session_id:uid})),/SESSION_SCOPE/);
 const fresh=k.token(now);
 await sessions.rebind(s,fresh);assert.equal(await sessions.authorize(s,'free'),uid);
 await assert.rejects(sessions.rebind(s,fresh),/SESSION_SCOPE/);
 s.readyState=3;await assert.rejects(sessions.authorize(s,'free'));
});
test('VIP checked every match without any Admin grant or token metadata trust',async()=>{
 const k=fixtureKey();let allowed=true,checks=0;
 const s={readyState:1},keys=keyring({issuer,clock:()=>epoch,fetchKeys:async()=>({keys:[k.jwk]})});
 const sessions=gameSessions({keys,checkVip:async id=>{assert.equal(id,uid);checks++;return allowed;}});
 await sessions.bind(s,k.token(epoch,{app_metadata:{admin:true,vip:true}}));
 await sessions.authorize(s,'vip');allowed=false;
 await assert.rejects(sessions.authorize(s,'vip'),/VIP_DENIED/);
 await assert.rejects(sessions.authorize(s,'admin'),/MODE/);
 assert.equal(checks,2);
});
test('refresh does not start for idle/valid token and coalesces only same owner',async()=>{
 let calls=0,release;const renew=refreshOwner({clock:()=>epoch,renew:async()=>{calls++;await new Promise(r=>release=r);}});
 assert.equal(await renew({active:false,expiresAtMs:epoch}),false);
 assert.equal(await renew({active:true,expiresAtMs:epoch+120000}),false);
 const p=Array.from({length:30},()=>renew({active:true,expiresAtMs:epoch+10000}));
 assert.equal(calls,1);release();assert.ok((await Promise.all(p)).every(Boolean));
 assert.equal(await renew({active:true,expiresAtMs:epoch+10000}),false);
 assert.equal(calls,1);
});
test('refresh failure clears in-flight and delays immediate retry',async()=>{
 let now=epoch,n=0;const renew=refreshOwner({clock:()=>now,renew:async()=>{if(++n===1)throw Error('timeout');}});
 const request=()=>renew({active:true,expiresAtMs:epoch+300});
 await assert.rejects(request(),/timeout/);await assert.rejects(request(),/REFRESH_BACKOFF/);
 now+=5000;assert.equal(await request(),true);
});
