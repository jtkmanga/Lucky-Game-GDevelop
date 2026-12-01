'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createRequire}=require('node:module');
const base=process.env.LUCKY_SOURCE;
const port=+process.env.LUCKY_WIRE_PORT,password=process.env.LUCKY_WIRE_PW;
assert.ok(path.isAbsolute(base)&&port>=55000&&port<56000&&/^[0-9a-f]{48}$/.test(password)&&!process.env.RAILWAY_ENVIRONMENT_ID);
const req=createRequire(path.join(base,'meter-loader.cjs'));
const pg=req('pg');
const config=user=>({host:'127.0.0.1',port,database:'lucky_wire_lab',user,password,ssl:false,max:1});
const tlsFile=path.join(base,'backend/supabase/pg-tls-config.cjs');
req(tlsFile);
// Deliberately override the connection config of the disposable harness only;
// app SQL and grants remain unmodified, and no hosted URL can be constructed.
const gameClients=[];
const adminClients=[];
const Original=pg.Pool;
pg.Pool=class extends Original{constructor(options){super(options);this.on('connect',c=>gameClients.push(c));}};
req.cache[tlsFile].exports={poolConnectionOptions:()=>config('lucky_game_server_login')};
const {createRailwayStore}=req('./backend/supabase/game-store.cjs');
const {requireRoomAccess}=req('./backend/auth/room-access.cjs');
const authPath=path.join(base,'backend/auth/supabase-access-token.cjs');
const fixtureHost=fs.readFileSync(authPath,'utf8').match(/match\[1\]!=='([a-z0-9]{10,32})'/)?.[1];
assert.ok(fixtureHost);
const {requirePlayerIdentity}=req(authPath);
const {createPgAdminRoomCounts}=req('./backend/admin/pg-room-counts.cjs');
const rules=req('./backend/railway/rules.js');
process.env.SUPABASE_URL='https://'+fixtureHost+'.supabase.co';
process.env.SUPABASE_PUBLISHABLE_KEY='test-only';
const store=createRailwayStore('ignored-local-only');
const reader=new Original(config('meter_admin_reader'));reader.on('connect',c=>adminClients.push(c));
const uid=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
const room='10000000-0000-4000-8000-000000000021',owner='10000000-0000-4000-8000-000000000020';
const token='x'.repeat(64);
let authBodyBytes=0,target=1;
const authCalls=[];
globalThis.fetch=async (url,opts)=>{
 assert.equal(url,process.env.SUPABASE_URL+'/auth/v1/user');
 assert.equal(opts.headers.authorization,'Bearer '+token);
 const user={id:uid(target),aud:'authenticated',role:'authenticated',email:'synthetic@example.invalid',
   email_confirmed_at:'2026-11-29T00:00:00.000Z',
   app_metadata:{provider:'google',providers:['google']},
   user_metadata:{full_name:'ตัวอย่าง ผู้เล่น Google',avatar_url:'https://example.invalid/'+('a'.repeat(120)),provider_id:'0'.repeat(21)},
   identities:[{id:'0'.repeat(21),user_id:uid(target),provider:'google',identity_data:{email:'synthetic@example.invalid',sub:'0'.repeat(21),name:'ตัวอย่าง Google',avatar_url:'https://example.invalid/'+('b'.repeat(120))},created_at:'2026-11-29T00:00:00.000Z'}]};
 const body=JSON.stringify(user);
 authBodyBytes+=Buffer.byteLength(body);authCalls.push('synthetic /user');
 return new Response(body,{headers:{'Content-Type':'application/json'}});
};
const admin=createPgAdminRoomCounts({verifyIdentity:requirePlayerIdentity,reader});
const auth=()=>requirePlayerIdentity({accessToken:token,uid:uid(125)});
const measure=async(label,clients,fn)=>{
 const wire=()=>clients.reduce((s,c)=>[s[0]+c.connection.stream.bytesWritten,s[1]+c.connection.stream.bytesRead],[0,0]);
 const before=wire(), beforeBody=authBodyBytes, beforeCalls=authCalls.length;
 const result=await fn();
 const [pgUp,pgDown]=wire().map((n,i)=>n-before[i]);
 return {label,pgUp,pgDown,syntheticAuthBodyBytes:authBodyBytes-beforeBody,authCalls:authCalls.length-beforeCalls,result};
};
(async()=>{
 try{
 const ops=[];
 await store.health(); await reader.query('SELECT 1');
 const gm=(n,f)=>measure(n,gameClients,f), am=(n,f)=>measure(n,adminClients,f);
 ops.push(await gm('join_identity_existing_profile',async()=>{
  const id=await auth(); assert.equal(id.uid,uid(1));return (await store.player(id.uid,'ชื่อทดสอบ')).uid===uid(1);
 }));
 target=125;
 ops.push(await gm('first_identity_new_profile',async()=>{
  const id=await auth(); return (await store.player(id.uid,'ผู้เล่นใหม่')).uid===uid(125);
 }));
 target=1;
 ops.push(await gm('vip_eligibility',async()=>requireRoomAccess(await auth(),'vip',store)));
 target=2;
 ops.push(await gm('vip_denied',async()=>{await assert.rejects(async()=>requireRoomAccess(await auth(),'vip',store),{code:'VIP_ACCESS_DENIED'});return true;}));
 const today=Date.now();
 for(const n of [10,50,100])ops.push(await gm('rank_top_'+n,async()=>{
  const rs=await store.leaderboard('free',today-86400000,today+86400000,n);
  assert.equal(rs.length,n);assert.ok(rs.every(r=>r.score==='42'));return rs.length;
 }));
 const game=rules.create(['ก','ข','ค','ง'],'free',()=>.44);
 for(let i=0;i<32;i++){if(game.over)break;rules.turn(game,(i%6)+1,()=>.5);}
 assert.equal(game.over,false);
 await store.initializeRoom({roomId:room,ownerId:owner,mode:'free',seats:[1,2,3,4].map(i=>({uid:uid(i),name:'QA '+i})),game,deadlineMs:today+20000});
 target=1;
 ops.push(await gm('resume_fast_identity_only',async()=>{assert.equal((await auth()).uid,uid(1));return true;}));
 ops.push(await gm('resume_cold_uid_plus_lease_snapshot',async()=>{
  const id=await auth();
  const key=await store.findResumableRoomForUid(id.uid); assert.equal(key,room);
  const got=await store.acquireRoomLease(key,owner);assert.ok(got);
  const saved=await store.loadRoom(key); assert.equal(saved.lease_owner,owner);
  assert.equal(Number(saved.lease_epoch),got.leaseEpoch);
  assert.ok(saved.seats.some(seat=>seat.uid===id.uid));return true;
 }));
 target=125;
 ops.push(await gm('resume_no_owned_room',async()=>{const id=await auth();assert.equal(await store.findResumableRoomForUid(id.uid),null);return true;}));
 target=1;
 ops.push(await am('admin_room_counts',async()=>{const r=await admin({accessToken:token});assert.equal(r.length,6);return r.length;}));
 target=2;
 ops.push(await am('admin_denied',async()=>{await assert.rejects(()=>admin({accessToken:token}),/ADMIN_ACCESS_DENIED/);return true;}));
 const c=new pg.Client(config('lucky_game_server_login'));await c.connect();
 try{
 for(const pair of [[1,3,true],[1,2,false]])ops.push(await measure('vip_pair_lock_'+(pair[2]?'eligible':'denied'),[c],async()=>{
 const r=await c.query('SELECT game.lock_vip_pair($1::uuid,$2::uuid) AS admitted',pair.slice(0,2).map(uid));
 assert.equal(r.rows[0]?.admitted,pair[2]);return true;
 }));
 ops.push(await measure('score_own_ledger_page_20_fixture',[c],async()=>{
  const r=await c.query('SELECT mode,kind,points,created_at FROM game.score_events WHERE uid=$1 ORDER BY created_at DESC,event_id LIMIT 20',[uid(124)]);
  assert.equal(r.rows.length,20);assert.ok(r.rows.every(x=>x.points>0));return r.rows.length;
 }));
 }finally{await c.end();}
 console.log(JSON.stringify({ops,scope:'disposable PG 17 wire after handshake; actual DB adapter; synthetic Auth JSON only, not GoTrue/OAuth/full HTTP'},null,2));
 }finally{await reader.end();await store.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
