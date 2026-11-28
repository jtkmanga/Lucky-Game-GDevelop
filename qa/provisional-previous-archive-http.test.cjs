'use strict';
const assert=require('node:assert/strict'),test=require('node:test');
const {createProvisionalPreviousArchiveHttp}=require('../backend/railway/provisional-previous-archive-http.cjs');
const {previousPeriod}=require('../backend/storage/score-periods.cjs');
const now=Date.parse('2026-11-29T08:00:00Z');
const base='/api/leaderboard/previous?';
function fixture({drift=false,missing=false,badStartup=false}={}){
 const seen=[];
 const grants={reader_identity:true,archive_only:true,separated:true,full_archive_visibility:true};
 let state='I';
 const pool={
  async query(){seen.push('startup');return {rowCount:1,rows:[{...grants,separated:!badStartup}]};},
  async connect(){seen.push('checkout');return {
   getTransactionStatus:()=>state,
   release:drop=>seen.push(drop?'discard':'reuse'),
   async query(sql,args){
    if(sql.startsWith('BEGIN')){seen.push(sql);state='T';return {command:'BEGIN'};}
    if(sql==='ROLLBACK'){seen.push(sql);state='I';return {command:sql};}
    if(sql.includes('AS reader_identity')){seen.push('role check');return {rowCount:1,rows:[{...grants,separated:!drift}]};}
    assert.match(sql,/FROM game.leaderboard_archives/);seen.push('snapshot');
    const p=previousPeriod(args[0],now);
    assert.equal(args[1],p.startMs);
    return {rows:missing?[]:[{mode:p.mode,period_start_ms:String(p.startMs),period_end_ms:String(p.endMs),
       snapshot:[['🥇','👤','ผู้เล่น','10']]}]};
   }
  };}
 };
 const store={getVipEntitlement:async id=>{seen.push('VIP check');return id==='entitled'?{uid:id,tier:'vip',status:'active',expiresAtMs:Date.now()+60000}:null;}};
 const verifyIdentity=async ({accessToken})=>{seen.push('auth');return {uid:accessToken};};
 return {seen,make:()=>createProvisionalPreviousArchiveHttp({archivePool:pool,expectedReaderLogin:'fixture_reader',
  verifyIdentity,store,clock:()=>now})};
}
async function request(handler,url,token=null,method='GET'){
 const reply={};
 await handler({url,method,headers:token?{authorization:'Bearer '+token}:{}},
  {writeHead:(code,headers)=>Object.assign(reply,{code,headers}),end:body=>{if(body)reply.json=JSON.parse(body);}});
 return reply;
}
test('rejects an overprivileged role before returning any handler',async()=>{
 await assert.rejects(fixture({badStartup:true}).make(),/READER_CONTRACT/);
});
test('requires auth and VIP before archive checkout; refuses arbitrary dates and extra parameters',async()=>{
 const f=fixture(),handler=await f.make();
 assert.equal((await request(handler,base+'mode=free')).code,401);
 assert.equal((await request(handler,base+'mode=vip','free-user')).code,403);
 assert.equal((await request(handler,base+'mode=free&startMs=1','free-user')).code,400);
 assert.equal((await request(handler,base+'mode=free&mode=vip','free-user')).code,400);
 assert.equal((await request(handler,base+'mode=free','free-user','POST')).code,405);
 assert.equal((await request(handler,'/api/live?mode=free','free-user')).code,404);
 assert.equal(f.seen.includes('checkout'),false);
});
test('successful read returns only provisional past snapshot and discards each checkout',async()=>{
 for(const [mode,token] of [['free','free-user'],['vip','entitled']]){
  const f=fixture(),h=await f.make(),reply=await request(h,base+'mode='+mode,token);
  assert.equal(reply.code,200);
  assert.equal(reply.headers['Cache-Control'],'private, no-store');
  assert.deepEqual(reply.json,{status:'available',provisional:true,period:previousPeriod(mode,now),rows:[['🥇','👤','ผู้เล่น','10']]});
  assert.deepEqual(f.seen.slice(-6),['checkout','BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY','role check','snapshot','ROLLBACK','discard']);
 }
});
test('role drift stops read, while absent snapshot remains missing without live fallback',async()=>{
 let f=fixture({drift:true});
 assert.equal((await request(await f.make(),base+'mode=free','free-user')).code,503);
 assert.equal(f.seen.includes('snapshot'),false);
 assert.equal(f.seen.at(-1),'discard');
 f=fixture({missing:true});const r=await request(await f.make(),base+'mode=free','free-user');
 assert.equal(r.code,200);
 assert.deepEqual(r.json,{status:'missing',provisional:true,period:previousPeriod('free',now),rows:[]});
 assert.equal(f.seen.filter(x=>x==='snapshot').length,1);
});
