'use strict';
const {reconcile}=require('./soak-reconcile.cjs');
const {recoverLost}=require('./soak-bind-lost.cjs');
const {openSync,closeSync,writeFileSync,readFileSync,renameSync,fsyncSync,unlinkSync}=require('node:fs');
const {dirname}=require('node:path'),{randomUUID}=require('node:crypto');
const id=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const roles=['a','b','runner'];
function validate(m){
 if(!m||!id.test(m.project??'')||!id.test(m.environment??'')||!/^qa-sgsoak-[a-f0-9]{8}$/.test(m.name??'')||
 !/^[a-f0-9]{40}$/.test(m.sha??'')||!roles.every(k=>id.test(m.services?.[k]??''))||
 new Set(roles.map(k=>m.services[k])).size!==3)throw Error('bad isolated run scope');
}
function diskJournal(path){
 function write(dst,value,flag){
  const f=openSync(dst,flag,0o600);
  try{writeFileSync(f,JSON.stringify(value)+'\n');fsyncSync(f);}finally{closeSync(f);}
 }
 function syncDir(){const f=openSync(dirname(path),'r');try{fsyncSync(f);}finally{closeSync(f);}}
 return {
  start(v){write(path,v,'wx');syncDir();},
  save(v){
   const temp=path+'.'+randomUUID();
   try{write(temp,v,'wx');renameSync(temp,path);syncDir();}
   finally{try{unlinkSync(temp);}catch(e){if(e.code!=='ENOENT')throw e;}}
  },
  load(){return JSON.parse(readFileSync(path,'utf8'));}
 };
}
function exact(m,row,k){
 return !!row&&row.project===m.project&&row.environment===m.environment&&row.service===m.services[k];
}
function safety(m,rows){
 if(!Array.isArray(rows)||rows.length!==3)return false;
 return roles.every(k=>{
  const rs=rows.filter(r=>exact(m,r,k));if(rs.length!==1)return false;
  const r=rs[0];
  return r.name===m.name&&r.region==='asia-southeast1-eqsg3a'&&r.replicas===1&&
   r.restart==='NEVER'&&r.vcpu===1&&Number.isSafeInteger(r.memoryBytes)&&r.memoryBytes>0&&r.memoryBytes<=500000000&&
   r.publicDomains===0&&r.tcpProxies===0&&r.volumes===0&&r.sourceSealed===true&&r.deployment===null;
 });
}
async function call(ms,fn){
 const ac=new AbortController();let t;
 try{return await Promise.race([Promise.resolve().then(()=>fn(ac.signal)),
   new Promise((_,bad)=>{t=setTimeout(()=>{ac.abort();bad(Error('QA_PROVIDER_TIMEOUT'));},ms);})]);}
 finally{clearTimeout(t);}
}
async function recover({journal,store,io,cleanupOptions={},requestMs=5000}){
 // The source seal must be proven by io.read; an ACK here is not proof.
 let sealedAck=false;
 try{sealedAck=(await call(requestMs,signal=>io.freeze({journal:structuredClone(journal),signal})))===true;}catch{}
 // Only an authenticated complete listing on the scoped provider adapter
 // may opt in. Missing, late or contradictory evidence keeps the old guard.
 let recovered=[];
 if(typeof io.readBinding==='function'){
  try{
   const read=signal=>io.readBinding({project:journal.project,environment:journal.environment,signal});
   const first=await call(requestMs,read),second=await call(requestMs,read);
   const matches=recoverLost(journal,first,second);
   if(matches.length){
    const next=structuredClone(journal);
    for(const b of matches)next.slots[b.role].deployment=b.id;
    store.save(next); // persist exact ID before any destructive call
    journal=next;recovered=matches.map(b=>b.role);
   }
  }catch{}
 }
 const cleanup=await reconcile({journal,io,requestMs,...cleanupOptions});
 let journalSaved=true;
 try{store.save({...journal,phase:cleanup.status});}catch{journalSaved=false;}
 return {sealedAck,cleanup,journalSaved,recovered};
}
async function rollout({manifest,store,io,requestMs=5000,cleanupOptions={}}){
 validate(manifest);
 if(!Number.isSafeInteger(requestMs)||requestMs<1||requestMs>18000)throw Error('bad provider timeout');
 const m=structuredClone(manifest);
 const journal={project:m.project,environment:m.environment,sha:m.sha,phase:'preflight',
  slots:Object.fromEntries(roles.map(k=>[k,{service:m.services[k],deployment:null,attempted:false}]))};
 // Never overwrite a prior run journal or auto-retry a staged source apply.
 store.start(structuredClone(journal));
 let armed=false;
 try{
  const pre=await call(requestMs,signal=>io.preflight({manifest:structuredClone(m),signal}));
  if(!safety(m,pre)){
   store.save({...journal,phase:'BLOCKED_PREFLIGHT'});
   return {phase:'BLOCKED_PREFLIGHT'};
  }
  for(const k of roles){
   journal.phase='apply-'+k;
   Object.assign(journal.slots[k],{attempted:true,emptyProof:true,oneApply:true,issuedAt:Date.now()});
   store.save(structuredClone(journal));armed=true;
   const result=await call(requestMs,signal=>io.apply({manifest:structuredClone(m),role:k,signal}));
   if(!exact(m,result,k)||result.sha!==m.sha||!id.test(result.deployment??'')||
    Object.values(journal.slots).some(x=>x.deployment===result.deployment))throw Error('unverified deployment identity');
   journal.slots[k].deployment=result.deployment;
   store.save(structuredClone(journal));
   const health=await call(requestMs,signal=>io.health({manifest:structuredClone(m),role:k,deployment:result.deployment,signal}));
   if(!exact(m,health,k)||health.sha!==m.sha||health.restart!=='NEVER'||health.deployment!==result.deployment||
    health.ready!==true)throw Error('readiness or restart policy unverified');
  }
  journal.phase='RUNNING';
  store.save(structuredClone(journal));
  return {phase:'RUNNING',journal:structuredClone(journal)};
 }catch{
  if(!armed)return {phase:'BLOCKED_PREFLIGHT'};
  return {phase:'ROLLOUT_FAILED',...(await recover({journal,store,io,cleanupOptions,requestMs}))};
 }
}
module.exports={rollout,recover,diskJournal,safety};
