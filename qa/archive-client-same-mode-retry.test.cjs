'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../backend/railway/provisional-archive-client.js'),'utf8');
const tick=()=>new Promise(r=>setImmediate(r));
function setup(){
 const calls=[];
 const make=vm.runInNewContext(src+'\ncreatePreviousArchiveClient',{AbortController,
  fetch:(url,options)=>new Promise((resolve,reject)=>calls.push({url,options,resolve,reject}))});
 const cli=make(()=>{});cli.setSession({access_token:'fixture-only'});return {cli,calls};
}
const score=(mode,points)=>({ok:true,json:async()=>({status:'available',provisional:true,period:{mode},rows:[['🥇','👤','ผู้เล่น',points]]})});
test('one deliberate same-mode reopen retries transient 503; repaint never loops',async()=>{
 const {cli,calls}=setup();
 cli.rowsFor('free');calls[0].resolve({ok:false,status:503});await tick();
 for(let i=0;i<7;i++)cli.rowsFor('free');assert.equal(calls.length,1);
 cli.retryOnExplicitOpen();cli.retryOnExplicitOpen();assert.equal(calls.length,2);
 calls[1].resolve(score('free','30'));await tick();assert.equal(cli.rowsFor('free')[0][3],'30');
});
test('403, repeated outages and canceled stale sessions do not auto retry',async()=>{
 const a=setup();a.cli.rowsFor('vip');a.calls[0].resolve({ok:false,status:403});await tick();
 a.cli.retryOnExplicitOpen();assert.equal(a.calls.length,1);
 const b=setup();b.cli.rowsFor('free');b.calls[0].reject(Error('offline'));await tick();b.cli.retryOnExplicitOpen();
 b.calls[1].resolve({ok:false,status:503});await tick();b.cli.retryOnExplicitOpen();assert.equal(b.calls.length,2);
 const c=setup();c.cli.rowsFor('free');c.cli.setSession(null);c.calls[0].resolve({ok:false,status:503});
 await tick();c.cli.retryOnExplicitOpen();assert.equal(c.calls.length,1);
});
