'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {inspect,reconcile}=require('./soak-reconcile.cjs');
function kit({runner=false,b=true}={}){
 const p=randomUUID(),e=randomUUID(),sha='a'.repeat(40);
 const allowed={a:true,b,runner};
 const slots=Object.fromEntries(Object.keys(allowed).map(k=>[k,{service:randomUUID(),deployment:allowed[k]?randomUUID():null}]));
 const j={project:p,environment:e,sha,slots};
 const rows=Object.values(slots).filter(x=>x.deployment).map(x=>({...x,project:p,environment:e,sha,status:'SUCCESS'}));
 return {j,s:{project:p,environment:e,complete:true,sourceSealed:{a:true,b:true,runner:true},rows}};
}
const options={windowMs:145,pollMs:5,requestMs:18};
test('partial rollout cancels build and removes running worker; uncreated runner untouched',async()=>{
 const {j,s}=kit();s.rows[1].status='BUILDING';
 const calls=[];
 const r=await reconcile({journal:j,...options,io:{read:()=>structuredClone(s),act:x=>{
  calls.push([x.id,x.action]);s.rows.find(q=>q.deployment===x.id).status=x.action==='CANCEL'?'CANCELED':'REMOVED';return true;
 }}});
 assert.equal(r.status,'VERIFIED_REMOVED');assert.equal(r.reads,3);
 assert.deepEqual(calls,[[j.slots.a.deployment,'REMOVE'],[j.slots.b.deployment,'CANCEL']]);
});
test('late timeout with mutation committed is recovered by fresh readbacks, not duplicating the stop',async()=>{
 const {j,s}=kit({b:false});let calls=0,first=true;
 const r=await reconcile({journal:j,...options,io:{read:()=>{
  if(first){first=false;throw Error('read timeout');}
  return structuredClone(s);
 },act:x=>{
  calls++;s.rows[0].status='REMOVED';
  return new Promise((_,reject)=>x.signal.addEventListener('abort',()=>reject(Error('ack lost')),{once:true}));
 }}});
 assert.equal(r.status,'VERIFIED_REMOVED');assert.equal(calls,1);assert.ok(r.unknown>=2);
});
test('late readback and an intervening failed read cannot be mistaken for two confirmations',async()=>{
 const {j,s}=kit({b:false});let read=0;
 const r=await reconcile({journal:j,...options,io:{read:()=>{
  read++;if(read===3)throw Error('temporary error');
  return structuredClone(s);
 },act:()=>{s.rows[0].status='REMOVED';return true;}}});
 assert.equal(r.status,'VERIFIED_REMOVED');assert.equal(r.reads,5);
});
test('wrong scope or a newly appeared row never targets that row; exact known worker still eligible',()=>{
 const {j,s}=kit({b:false});
 const before=inspect(j,{...s,environment:randomUUID()});
 assert.equal(before.scope,false);assert.equal(before.actions.length,0);
 s.rows.push({project:j.project,environment:j.environment,sha:j.sha,service:j.slots.runner.service,deployment:randomUUID(),status:'SUCCESS'});
 const got=inspect(j,s);
 assert.deepEqual(got.actions.map(x=>x.id),[j.slots.a.deployment]);
 assert.deepEqual(got.unresolved,['a','runner']);
});
test('an unsealed missing slot and unconfirmed ACK expire as unconfirmed, never as success',async()=>{
 const {j,s}=kit({b:false});s.sourceSealed.runner=false;
 let writes=0;
 const r=await reconcile({journal:j,...options,windowMs:44,io:{read:()=>structuredClone(s),act:()=>{
  writes++;s.rows[0].status='REMOVING';return true;
 }}});
 assert.equal(writes,1);assert.equal(r.status,'CLEANUP_UNCONFIRMED');
 assert.deepEqual(r.unresolved,['a','runner']);
});
test('a known deployment absent from listing is not removed without its terminal status',()=>{
 const {j,s}=kit();s.rows=[];
 const r=inspect(j,s);
 assert.deepEqual(r.unresolved,['a','b']);assert.deepEqual(r.actions,[]);
});
