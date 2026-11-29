'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {recoverLost}=require('./soak-bind-lost.cjs');
function fixture(){
 const project=randomUUID(),environment=randomUUID(),sha='a'.repeat(40),issuedAt=Date.now()-1000;
 const slots={a:{service:randomUUID(),deployment:randomUUID()},b:{service:randomUUID(),deployment:null,attempted:true,emptyProof:true,oneApply:true,issuedAt},runner:{service:randomUUID(),deployment:null}};
 const row={project,environment,sha,service:slots.b.service,deployment:randomUUID(),reason:'deploy',url:null,status:'SUCCESS',createdAt:new Date(issuedAt+20).toISOString()};
 const j={project,environment,sha,slots},first={project,environment,complete:true,sourceSealed:{b:true},observedAt:issuedAt+200,rows:[row]};
 const second=structuredClone(first);second.observedAt+=10;
 return {j,first,second,row};
}
test('only stable exact sealed deployment is recovered',()=>{
 const {j,first,second,row}=fixture();
 a.deepEqual(recoverLost(j,first,second),[{role:'b',id:row.deployment}]);
 a.deepEqual(recoverLost(j,first,{...second,observedAt:first.observedAt}),[]);
 a.deepEqual(recoverLost(j,first,{...second,complete:false}),[]);
 a.deepEqual(recoverLost(j,first,{...second,sourceSealed:{b:false}}),[]);
});
test('will not adopt old, extra, public, auto-triggered, or changed deployments',()=>{
 for(const drift of [{createdAt:'2020-01-01T00:00:00Z'},{reason:'redeploy'},{url:'https://example.com'},{sha:'b'.repeat(40)},{deployment:randomUUID()}]){
  const {j,first,second}=fixture();
  Object.assign(second.rows[0],drift);a.deepEqual(recoverLost(j,first,second),[]);
 }
 const {j,first,second,row}=fixture();
 second.rows.push({...row,deployment:randomUUID()});a.deepEqual(recoverLost(j,first,second),[]);
});
test('without fresh run baseline or an actual recorded apply there is no authority',()=>{
 for(const drift of [{attempted:false},{emptyProof:false},{oneApply:false}]){
  const {j,first,second}=fixture();
  Object.assign(j.slots.b,drift);a.deepEqual(recoverLost(j,first,second),[]);
 }
});
