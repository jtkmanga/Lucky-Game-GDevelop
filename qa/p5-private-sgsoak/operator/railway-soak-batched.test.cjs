'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {railwayIo}=require('./railway-soak-batched.cjs');
const roles=['a','b','runner'];
function fixture(){
 const journal={project:randomUUID(),environment:randomUUID(),sha:'a'.repeat(40),slots:Object.fromEntries(roles.map(k=>[k,{service:randomUUID(),deployment:randomUUID()}]))};
 const data={projectToken:{projectId:journal.project,environmentId:journal.environment},runnerLogs:[{timestamp:'2026-11-29T12:00:00Z',message:'sample'}],dbLogs:[]};
 for(const k of roles)data[k]={edges:[{node:{id:journal.slots[k].deployment,status:'SUCCESS',meta:{commitHash:journal.sha}}}],pageInfo:{hasNextPage:false}};
 const queries=[];
 const io=railwayIo('rlwy_proj_dummy_test_fixture_token',journal,async(_url,opt)=>{
  const {query,variables}=JSON.parse(opt.body);queries.push({query,variables});return {ok:true,json:async()=>({data})};
 });
 return {journal,data,io,queries};
}
test('one scoped read gets all statuses plus heartbeat and DB logs',async()=>{
 const {journal,io,queries}=fixture();
 const out=await io.readEvidence(journal);
 a.equal(queries.length,1);a.equal(out.runnerExited,false);a.equal(out.runnerLogs.length,1);
 a.equal(queries[0].variables.rd,journal.slots.runner.deployment);
 for(const k of roles)a.deepEqual(queries[0].variables[k],{projectId:journal.project,environmentId:journal.environment,serviceId:journal.slots[k].service});
});
test('a truncated exact-scope listing is rejected without writes',async()=>{
 const {journal,data,io,queries}=fixture();data.a.pageInfo.hasNextPage=true;
 await a.rejects(io.readEvidence(journal),/incomplete provider listing/);
 a.equal(queries.length,1);a.doesNotMatch(queries[0].query,/mutation/);
});
