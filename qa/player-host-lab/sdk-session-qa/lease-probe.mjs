import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {issuer,replica} from './lease.mjs';
const require=createRequire(import.meta.url);
const {Client}=require(process.env.LUCKY_PG_MODULE||'pg');
const port=+process.env.LUCKY_WIRE_PORT,password=process.env.LUCKY_WIRE_PW;
assert.ok(port>=55000&&port<56000&&/^[0-9a-f]{48}$/.test(password)&&!process.env.RAILWAY_ENVIRONMENT_ID);
const open=async()=>{const c=new Client({host:'127.0.0.1',port,database:'lucky_wire_lab',user:'lucky_wire_lab',password});await c.connect();return c;};
const db=await open(),a=await open(),b=await open();
let now=1800000000000,providerCalls=0,vipChecks=0,vip=true;
const clock=()=>now, uid='00000000-0000-4000-8000-000000000001',sid='10000000-0000-4000-8000-000000000001';
const provider=issuer({db,clock,verifyProvider:async proof=>{providerCalls++;assert.equal(proof,'trusted-test-only');return {uid,sid};}});
const checkVip=async u=>{assert.equal(u,uid);vipChecks++;return vip;};
const one=replica({db:a,clock,checkVip}),two=replica({db:b,clock,checkVip});
const x={readyState:1},y={readyState:1},z={readyState:1};
const bytes=c=>[c.connection.stream.bytesWritten,c.connection.stream.bytesRead];
const measure=async(c,op)=>{const at=bytes(c);await op();const [up,down]=bytes(c).map((x,i)=>x-at[i]);return {pgUp:up,pgDown:down};};
try{
 await db.query(await readFile(new URL('./leases.sql',import.meta.url),'utf8'));
 await one.poll();await two.poll();
 const idlePoll=await measure(b,()=>two.poll());
 let opaque;
 const issue=await measure(db,async()=>{opaque=await provider.issue('trusted-test-only');});
 const reconnect=await measure(a,()=>one.bind(x,opaque));
 await two.bind(y,opaque); // Same identity after cross-worker reconnect.
 const perPlay=await measure(b,async()=>{for(let i=0;i<1000;i++)assert.equal(await two.authorize(y,'free'),uid);});
 assert.deepEqual(perPlay,{pgUp:0,pgDown:0});
 await two.authorize(y,'vip');vip=false;await assert.rejects(two.authorize(y,'vip'),/VIP_DENIED/);
 await assert.rejects(two.authorize(y,'admin'),/MODE_SCOPE/);
 const stored=await db.query('SELECT hash FROM session_qa.lease');assert.equal(stored.rowCount,1);
 assert.notEqual(stored.rows[0].hash,opaque);
 await provider.revokeBoundProviderSession({uid,sid});
 await assert.rejects(one.bind(z,opaque),/GAME_SESSION_DENIED/);
 await assert.rejects(provider.issue('trusted-test-only'),/PROVIDER_SESSION_REVOKED/);
 now+=5000;
 const oneRevoke=await measure(b,()=>two.poll());
 await assert.rejects(two.authorize(y,'free'),/GAME_SESSION_DENIED/);
 now+=15001;await assert.rejects(one.authorize(x,'free'),/REVOCATION_STALE/);
 const freshReplica=replica({db:a,clock});
 await freshReplica.poll();await assert.rejects(freshReplica.bind(z,opaque),/GAME_SESSION_DENIED/);
 // Separate provider session to verify absolute expiry without a revocation.
 const p=issuer({db,clock,verifyProvider:async()=>({uid,sid:'10000000-0000-4000-8000-000000000002'})});
 const unrevoked=await p.issue('fixture');
 await freshReplica.bind(z,unrevoked);
 now+=8*3600000;await freshReplica.poll();
 await assert.rejects(freshReplica.authorize(z,'free'),/GAME_SESSION_DENIED/);
 await provider.revokeBoundProviderSession({uid,sid:'10000000-0000-4000-8000-000000000003'});
 await db.query('DELETE FROM session_qa.revocations WHERE seq=(SELECT seq FROM session_qa.feed_head WHERE id=1)');
 await assert.rejects(freshReplica.poll(),/REVOCATION_GAP/);
 assert.equal(providerCalls,2);assert.equal(vipChecks,2);
 console.log(JSON.stringify({proofs:['hash only at rest','cross-replica reconnect','1,000 verified active plays','VIP grant freshness','no Admin','new bind denied after persisted revoke','previous socket denied after feed refresh','stale feed denied','restart denies old credential','absolute expiry','lost revocation event detected from head mismatch'],
  issue,reconnect,idlePoll,oneRevoke,perPlay,providerVerificationAttemptsIncludingRevokedIssue:providerCalls,ttlHoursForModeledProof:8},null,2));
}finally{await Promise.all([db.end(),a.end(),b.end()]);}
