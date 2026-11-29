'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {manifest,platform,tickets}=require('./private-qa-contract.cjs');
const id=i=>'155601be-0000-4000-8000-'+String(i).padStart(12,'0');
const t=1795926720000, key='a'.repeat(64);
function plan(){return {runtimeBase:'ac871876e45b3885de3ee8f6719e414c5073c5b8',releaseSha:'b'.repeat(40),
 run:id(1),ref:'tpwmcozkzlvolehozzri',project:'5d695e45-30fe-4b08-b0d0-0b0d250937eb',
 environment:id(2),environmentName:'qa-sg20-155601be',region:'asia-southeast1-eqsg3a',
 services:{a:id(3),b:id(4),runner:id(5)},roster:Array.from({length:20},(_,i)=>id(20+i)),
 urls:['a','b'].map(k=>'ws://qa-sg20-'+k+'-155601be.railway.internal:8080/ws'),
 armedAt:t,intake:t+5000,expiry:t+7000,timer:1200,maxConnections:20,maxRooms:5,maxTurns:4};}
function env(m){return {RAILWAY_PROJECT_ID:m.project,RAILWAY_ENVIRONMENT_ID:m.environment,
 RAILWAY_ENVIRONMENT_NAME:m.environmentName,RAILWAY_SERVICE_ID:m.services.a,
 RAILWAY_DEPLOYMENT_ID:id(6),LUCKY_SG20_ARM:'approved-private-only',RAILWAY_REPLICA_REGION:'asia-southeast1-eqsg3a',
 RAILWAY_GIT_COMMIT_SHA:m.releaseSha,RAILWAY_PRIVATE_DOMAIN:'qa-sg20-a-155601be.railway.internal',PORT:'8080'};}
test('exact private service and synthetic ticket only',()=>{
 const m=manifest(plan());platform(m,'a',env(m));
 const auth=tickets(m,key,()=>t),msg={type:'join',mode:'free',accessToken:auth.issue(m.roster[0],'a')};
 assert.deepEqual(auth.identify(msg,'a'),{uid:m.roster[0]});
 assert.equal(auth.checkHeader(auth.header('a'),'a'),true);
 assert.equal(auth.checkHeader(auth.header('a'),'b'),false);
 assert.throws(()=>auth.identify(msg,'b'));
 assert.throws(()=>auth.identify({...msg,resumeRoomId:id(10)},'a'));
 assert.throws(()=>auth.identify({...msg,mode:'vip'},'a'));
 assert.throws(()=>auth.issue(id(111),'a'));
});
for(const [k,v] of [
 ['RAILWAY_PUBLIC_DOMAIN','public.example.com'],['RAILWAY_TCP_PROXY_PORT','1111'],
 ['RAILWAY_REPLICA_REGION','iad'],['RAILWAY_GIT_COMMIT_SHA','c'.repeat(40)],['SUPABASE_URL','https://example.com'],
 ['RAILWAY_SERVICE_ID',id(4)],['PORT','3000'],['RAILWAY_ENVIRONMENT_ID','e0202327-924e-4913-9a3b-6c4493b2c31b'],
])test('platform refuses '+k,()=>{const m=manifest(plan());assert.throws(()=>platform(m,'a',{...env(m),[k]:v}));});
for(const url of ['ws://example.com:8080/ws','ws://127.0.0.1:8080/ws',
 'ws://qa-sg20-b-155601be.railway.internal:8080/ws','ws://qa-sg20-a-155601be.railway.internal:8080/ws?x=1'])
 test('hosted rejects '+url,()=>{const p=plan();p.urls[0]=url;assert.throws(()=>manifest(p));});
test('rejects capacity drift and pre/post-run tokens',()=>{
 assert.throws(()=>manifest({...plan(),maxConnections:100}));
 const m=manifest(plan());
 assert.throws(()=>tickets(m,key,()=>t-1).header('a'),/WINDOW_CLOSED/);
 assert.throws(()=>tickets(m,key,()=>m.intake).header('a'),/WINDOW_CLOSED/);
});
