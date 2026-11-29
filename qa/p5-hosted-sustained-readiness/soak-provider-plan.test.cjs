'use strict';
const {randomUUID}=require('node:crypto'),{test}=require('node:test'),a=require('node:assert/strict');
const {planStop}=require('./soak-provider-plan.cjs');
function fixture(){
 const project=randomUUID(),environment=randomUUID(),sha='a'.repeat(40),services={a:randomUUID(),b:randomUUID(),runner:randomUUID()};
 const rows=Object.values(services).map(service=>({project,environment,sha,service,deployment:randomUUID(),status:'SUCCESS'}));
 const deployments=Object.fromEntries(Object.keys(services).map((k,i)=>[k,rows[i].deployment]));
 return {manifest:{project,environment,sha,services,deployments},rows,startedAt:1000,deadline:120000,now:2000,lastHeartbeat:1900};
}
test('independent stop on no heartbeat, runner exit, or elapsed cutoff',()=>{
 const p=fixture();
 a.equal(planStop(p).state,'MONITOR');
 for(const q of [{now:46900},{runnerExited:true},{now:120000,lastHeartbeat:120000}]){
  const r=planStop({...p,...q});a.equal(r.state,'STOP_REQUIRED');
  a.deepEqual(r.actions,p.rows.map(x=>({id:x.deployment,action:'REMOVE'})));
 }
});
test('never targets another environment, an unpinned SHA, duplicate, or unknown resource',()=>{
 const p=fixture();
 for(const bad of [{project:randomUUID()},{environment:randomUUID()},{deployment:randomUUID()},{sha:'b'.repeat(40)},{deployment:p.rows[1].deployment},{status:'UNKNOWN'}]){
  const rows=[{...p.rows[0],...bad},...p.rows.slice(1)];
  a.deepEqual(planStop({...p,rows,runnerExited:true}),{state:'UNVERIFIED',actions:[]});
 }
});
test('accepted stop does not count as removal; repeat readback until all three gone',()=>{
 const p=fixture();p.rows[0].status='REMOVING';p.rows[1].status='BUILDING';p.rows[2].status='REMOVED';
 a.deepEqual(planStop({...p,runnerExited:true}),{state:'STOP_REQUIRED',actions:[{id:p.rows[1].deployment,action:'CANCEL'}]});
 p.rows.forEach(r=>r.status='REMOVED');a.equal(planStop(p).state,'REMOVED');
});
