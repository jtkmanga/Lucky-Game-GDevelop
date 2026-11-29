'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),path=require('node:path');
const root=process.env.LUCKY_REHEARSAL_RUNTIME??path.join(__dirname,'../private-sgsoak-dist');
const {onFalseRenewal,endTurn}=require(path.join(root,'backend/railway/lease-renewal-barrier.cjs'));
test('terminal write in flight skips false halt when commit durably finishes',()=>{
 const r={busy:true,game:{over:false}},current=()=>true;
 a.equal(onFalseRenewal(r,current),'deferred');r.game={over:true};
 endTurn(r,current,()=>a.fail('should not renew retired room'));
 a.equal(r.busy,false);a.equal(r.renewAfterTurn,false);
});
test('nonterminal completion rechecks at once; no-write false result still inspected',()=>{
 const r={busy:true,game:{over:false}},current=()=>true;let n=0;
 a.equal(onFalseRenewal(r,current),'deferred');
 endTurn(r,current,()=>{n++;a.equal(onFalseRenewal(r,current),'inspect');});
 a.equal(n,1);a.equal(onFalseRenewal(r,()=>false),'retired');
});
test('an ambiguous commit halt must not start a second lease check',()=>{
 const r={busy:true,game:{over:false}},current=()=>true;
 a.equal(onFalseRenewal(r,current),'deferred');r.halted=true;
 endTurn(r,current,()=>a.fail('halt must stay in effect'));
});
