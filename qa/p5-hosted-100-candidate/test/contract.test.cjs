'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const path=require('node:path'),fs=require('node:fs');
const root=['../private-sg100-dist','../../../private-sg100-dist'].map(p=>path.resolve(__dirname,p))
 .find(p=>fs.existsSync(path.join(p,'compiled-run.json')))+path.sep;
const {manifest,platform,tickets}=require(root+'private-qa-contract.cjs');
const {verifyFrame,topology,latency,runHundred,firstTurnSlack}=require(root+'private-runner.cjs');
const {getBoard}=require(root+'backend/railway/board-maps.cjs');
const compiled=require(root+'compiled-run.json');
function fixture(){
 const at=Date.now(),tail='-'+compiled.run.slice(0,8);
 return {...compiled,type:'qa',roster:Array.from({length:100},()=>randomUUID()),maxConnections:100,maxRooms:25,maxTurns:4,
  project:'5d695e45-30fe-4b08-b0d0-0b0d250937eb',environment:randomUUID(),environmentName:'qa-sg100'+tail,
  services:{a:randomUUID(),b:randomUUID(),runner:randomUUID()},region:'asia-southeast1-eqsg3a',
  ref:'tpwmcozkzlvolehozzri',releaseSha:'a'.repeat(40),armedAt:at-1000,intake:at+20000,expiry:at+25000,timer:1200,
  urls:['a','b'].map(s=>'ws://qa-sg100-'+s+tail+'.railway.internal:8080/ws')};
}
test('scale package refuses SG20, out-of-limit scope and non-private manifests',async()=>{
 const x=fixture();assert.equal(manifest(x).roster.length,100);
 for(const drift of [{maxConnections:20},{maxRooms:5},{maxTurns:5},{roster:x.roster.slice(0,99)},
  {roster:[x.roster[1],...x.roster.slice(1)]},{urls:['ws://example.com:8080/ws',x.urls[1]]},
  {project:randomUUID()},{environment:'e0202327-924e-4913-9a3b-6c4493b2c31b'},{intake:x.expiry},
  {armedAt:x.expiry-900001},{ref:'llbkxnazkliskzcureec'}])assert.throws(()=>manifest({...x,...drift}),/REJECTED/);
 await assert.rejects(runHundred({...x,roster:x.roster.slice(0,99)},null),/RUNNER_SCOPE_REJECTED/);
});
test('provider variables and ticket binding fail closed',()=>{
 const m=manifest(fixture());
 const env={RAILWAY_PROJECT_ID:m.project,RAILWAY_ENVIRONMENT_ID:m.environment,RAILWAY_ENVIRONMENT_NAME:m.environmentName,
  RAILWAY_SERVICE_ID:m.services.a,RAILWAY_DEPLOYMENT_ID:randomUUID(),RAILWAY_REPLICA_REGION:'asia-southeast1-eqsg3a',
  LUCKY_SG100_ARM:'approved-private-only',RAILWAY_GIT_COMMIT_SHA:m.releaseSha,RAILWAY_PRIVATE_DOMAIN:new URL(m.urls[0]).hostname,PORT:'8080'};
 platform(m,'a',env);
 for(const drift of [{RAILWAY_PUBLIC_DOMAIN:'example.com'},{DATABASE_URL:''},{RAILWAY_GIT_COMMIT_SHA:'b'.repeat(40)},
  {RAILWAY_SERVICE_ID:m.services.b}])assert.throws(()=>platform(m,'a',{...env,...drift}),/PLATFORM_REJECTED/);
 let now=m.armedAt;const auth=tickets(m,'a'.repeat(64),()=>now);
 const msg={type:'join',mode:'free',accessToken:auth.issue(m.roster[0],'a')};
 assert.deepEqual(auth.identify(msg,'a'),{uid:m.roster[0]});
 assert.throws(()=>auth.identify(msg,'b'),/TICKET_REJECTED/);
 assert.throws(()=>auth.identify({...msg,resumeRoomId:randomUUID()},'a'),/TICKET_REJECTED/);
 now=m.intake;assert.throws(()=>auth.header('a'),/WINDOW_CLOSED/);
});
test('all four seats must agree on canonical board, absolute deadline, and actor at exact revision',()=>{
 const board={...getBoard(1),version:1},roomId=randomUUID(),deadline=20000;
 const game={board,map:1};
 const start=Array.from({length:4},(_,i)=>({type:'state',game,roomId,deadline,revision:0,seat:i,event:{type:'start'}}));
 verifyFrame(start,{roomId,revision:0,now:1000});
 for(const drift of [{deadline:deadline+1},{seat:2},{roomId:randomUUID()},{game:{...game,current:1}},{event:{type:'resume'}}]){
  const group=[...start];group[1]={...group[1],...drift};
  assert.throws(()=>verifyFrame(group,{roomId,revision:0,now:1000}),/DIVERGENT_STATE/);
 }
 assert.throws(()=>verifyFrame(start,{roomId,revision:0,now:deadline}),/BAD_STATE/);
 assert.throws(()=>verifyFrame(start.map(p=>({...p,game:{map:1,board:{...board,snakes:{}}}})),{roomId,revision:0,now:1000}),/BAD_BOARD/);
 const roll=start.map(p=>({...p,revision:1,event:{type:'roll',actor:0}}));
 verifyFrame(roll,{roomId,revision:1,now:1000});
 roll[2].event.actor=1;assert.throws(()=>verifyFrame(roll,{roomId,revision:1,now:1000}),/DIVERGENT_STATE/);
});
test('aggregate only: cross-instance room histogram and room-turn percentiles',()=>{
 const make=s=>Array.from(s,k=>({side:k}));
 const rooms=['aaaa','bbbb','aaab','abbb',...Array(21).fill('aabb')].map(make);
 assert.deepEqual(topology(rooms),{sides:{a:50,b:50},hist:{'4+0':2,'3+1':2,'2+2':21}});
 rooms[0]=make('bbbb');assert.throws(()=>topology(rooms),/TOPOLOGY_REJECTED/);
 assert.deepEqual(latency(Array.from({length:100},(_,i)=>100-i)),{n:100,p95Ms:95,p99Ms:99,maxMs:100});
 assert.throws(()=>latency(Array(99).fill(0)),/BAD_SAMPLES/);
});

test('staggered rooms: the earliest deadline gates first dispatch, not the last completed room',()=>{
 const from=10000,deadline=from+20000,rooms=[deadline,...Array(24).fill(deadline+2500)];
 assert.equal(firstTurnSlack(rooms,from+4000),16000);
 assert.equal(firstTurnSlack(rooms,deadline-1000),1000);
 assert.throws(()=>firstTurnSlack(rooms,deadline-999),/INITIAL_TURN_WINDOW_SHORT/);
 assert.throws(()=>firstTurnSlack(rooms,deadline),/INITIAL_TURN_WINDOW_SHORT/);
});
