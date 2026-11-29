'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {mkdtempSync,rmSync,statSync}=require('node:fs'),{tmpdir}=require('node:os'),{join}=require('node:path');
const {rollout,recover,diskJournal}=require('./soak-rollout.cjs');
function fixture(t){
 const project=randomUUID(),environment=randomUUID(),sha='a'.repeat(40),name='qa-sgsoak-abcdef01';
 const services={a:randomUUID(),b:randomUUID(),runner:randomUUID()},manifest={project,environment,sha,name,services};
 const dir=mkdtempSync(join(tmpdir(),'lg-soak-journal-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const path=join(dir,'run.json'),store=diskJournal(path);
 const scope={project,environment},seen=[],rows=[];
 const pre=Object.values(services).map(service=>({...scope,service,name,region:'asia-southeast1-eqsg3a',replicas:1,restart:'NEVER',vcpu:1,
   memoryBytes:500000000,publicDomains:0,tcpProxies:0,volumes:0,sourceSealed:true,deployment:null}));
 let sealed=false;
 const io={preflight:()=>pre,apply:({role})=>{
  a.equal(store.load().slots[role].attempted,true);seen.push(role);
  const r={...scope,sha,service:services[role],deployment:randomUUID(),status:'SUCCESS'};
  rows.push(r);return {...r};
 },health:({role,deployment})=>({...scope,sha,restart:'NEVER',service:services[role],deployment,ready:true}),
 freeze:()=>{sealed=true;return true;},read:()=>({...scope,complete:true,sourceSealed:{a:sealed,b:sealed,runner:sealed},rows:structuredClone(rows)}),
 act:x=>{rows.find(r=>r.deployment===x.id).status='REMOVED';return true;}};
 return {manifest,store,io,pre,seen,rows,path,requestMs:60,cleanupOptions:{windowMs:130,pollMs:5}};
}
test('journal survives reopen and runner starts only after both exact listener checks',async t=>{
 const f=fixture(t),trail=[],health=f.io.health;
 f.io.health=x=>{trail.push('healthy-'+x.role);return health(x);};
 const apply=f.io.apply;f.io.apply=x=>{trail.push('apply-'+x.role);return apply(x);};
 const r=await rollout(f);
 a.equal(r.phase,'RUNNING');
 a.deepEqual(trail,['apply-a','healthy-a','apply-b','healthy-b','apply-runner','healthy-runner']);
 a.equal(statSync(f.path).mode&0o777,0o600);
 const read=diskJournal(f.path);a.deepEqual(read.load(),r.journal);
 await a.rejects(rollout({...f,store:read}),{code:'EEXIST'});
});
test('unsafe restart policy blocks before any apply; unknown public scope also blocks',async t=>{
 const f=fixture(t);f.pre[1].restart='ON_FAILURE';
 a.equal((await rollout(f)).phase,'BLOCKED_PREFLIGHT');a.deepEqual(f.seen,[]);
 const g=fixture(t);g.pre[0].tcpProxies=1;
 a.equal((await rollout(g)).phase,'BLOCKED_PREFLIGHT');a.deepEqual(g.seen,[]);
});
test('second listener never healthy: cleans two known IDs without creating runner',async t=>{
 const f=fixture(t),health=f.io.health;
 f.io.health=x=>({...health(x),ready:x.role!=='b'});
 const r=await rollout(f);
 a.equal(r.phase,'ROLLOUT_FAILED');a.equal(r.cleanup.status,'VERIFIED_REMOVED');
 a.deepEqual(f.seen,['a','b']);a.equal(f.store.load().slots.runner.attempted,false);
});
test('apply acknowledgement lost: cleans known worker, never restages or guesses new ID',async t=>{
 const f=fixture(t),apply=f.io.apply;
 f.io.apply=x=>{
  const r=apply(x);
  if(x.role==='b')throw Error('ack lost');
  return r;
 };
 const r=await rollout(f);
 a.equal(r.cleanup.status,'CLEANUP_UNCONFIRMED');a.deepEqual(r.cleanup.unresolved,['b']);
 a.equal(f.rows[0].status,'REMOVED');a.equal(f.rows[1].status,'SUCCESS');a.deepEqual(f.seen,['a','b']);
});
test('reopened journal can stop a fully identified run without traffic runner cooperation',async t=>{
 const f=fixture(t);a.equal((await rollout(f)).phase,'RUNNING');
 const store=diskJournal(f.path),r=await recover({...f,store,journal:store.load()});
 a.equal(r.cleanup.status,'VERIFIED_REMOVED');a.equal(r.cleanup.issued,3);
});
test('sealed complete readbacks recover an ACK-lost deployment and persist before stop',async t=>{
 const f=fixture(t),apply=f.io.apply,act=f.io.act;
 f.io.apply=x=>{
  const r=apply(x),slot=f.store.load().slots[x.role];
  Object.assign(f.rows.at(-1),{reason:'deploy',url:null,createdAt:new Date(slot.issuedAt).toISOString()});
  if(x.role==='b')throw Error('apply completed but ACK lost');
  return r;
 };
 f.io.readBinding=async()=>{
  await new Promise(resolve=>setTimeout(resolve,3));
  return {...f.io.read(),observedAt:Date.now()};
 };
 f.io.act=x=>{a.equal(f.store.load().slots[x.role].deployment,x.id);return act(x);};
 const r=await rollout(f);
 a.deepEqual(r.recovered,['b']);a.equal(r.cleanup.status,'VERIFIED_REMOVED');
 a.deepEqual(f.seen,['a','b']);a.ok(f.rows.every(x=>x.status==='REMOVED'));
});
