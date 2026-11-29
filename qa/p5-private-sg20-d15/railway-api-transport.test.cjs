'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {boundApi}=require('./railway-api-transport.cjs');
const id=i=>'9ad3902d-0000-4000-8000-'+String(i).padStart(12,'0');
const signal=()=>AbortSignal.timeout(1500);
function mock({status='SUCCESS',mode='ok'}={}){
 const run=id(1),p={run,project:id(2),environment:id(3),environmentName:'qa-sg20-9ad3902d',
 dbRef:'tpwmcozkzlvolehozzri',role:'lg_p5p_'+run.replaceAll('-','').slice(0,24),
 deployments:['a','b','runner'].map((kind,i)=>({id:id(10+i),service:id(20+i),kind}))};
 const d=p.deployments[0],calls=[];
 const credential={kind:'railway-project-environment',environment:p.environment,token:'synthetic-not-a-real-token'};
 const fetchImpl=async (url,req)=>{
  assert.equal(url,'https://backboard.railway.com/graphql/v2');
  assert.equal(req.redirect,'error');
  assert.deepEqual(req.headers,{'Content-Type':'application/json','Project-Access-Token':credential.token});
  assert.ok(req.signal&&!req.signal.aborted);
  const b=JSON.parse(req.body);calls.push(b);
  if(b.query.includes('query Scope')){
   const edge={node:{id:mode==='absent'?id(99):d.id,status}};
   return {ok:true,json:async()=>({data:{deployments:{edges:mode==='duplicate'?[edge,edge]:[edge],
    pageInfo:{hasNextPage:mode==='truncated'}}},...(mode==='partial'?{errors:[{message:credential.token}]}:{})})};
  }
  if(mode==='lost')throw Error(credential.token);
  if(mode==='redirect')return {ok:true,redirected:true};
  return {ok:true,json:async()=>({data:{deploymentCancel:true,deploymentRemove:mode!=='falseAcknowledgement'}})};
 };
 const api=boundApi({plan:p,credential,fetchImpl});
 return {p,d,calls,api,credential,fetchImpl};
}
test('exact scoped list then ID-only mutation',async()=>{
 const {p,d,calls,api}=mock();
 assert.deepEqual(await api.changeDeployment(p,d,'deploymentRemove',signal()),{sent:true});
 assert.deepEqual(calls[0].variables,{input:{projectId:p.project,serviceId:d.service,environmentId:p.environment},first:30});
 assert.deepEqual(calls[1].variables,{id:d.id});
 assert.equal((await api.membership(p,d,signal())),'SUCCESS'); // ACK is not final proof
});
test('invalid credential or scope cannot send network requests',async()=>{
 const {p,d,calls,api,credential,fetchImpl}=mock();
 assert.throws(()=>boundApi({plan:p,credential:{...credential,environment:id(88)},fetchImpl}));
 await assert.rejects(api.changeDeployment({...p,environment:id(88)},d,'deploymentRemove',signal()),/UNBOUND_SCOPE/);
 await assert.rejects(api.changeDeployment(p,{...d,id:id(99)},'deploymentRemove',signal()),/UNBOUND_DEPLOYMENT/);
 await assert.rejects(api.changeDeployment(p,d,'serviceDelete',signal()),/DISALLOWED_OPERATION/);
 assert.equal(calls.length,0);
});
for(const mode of ['absent','duplicate','truncated','partial']){
 test('no mutation when membership is '+mode,async()=>{
  const {p,d,calls,api,credential}=mock({mode});
  await assert.rejects(api.changeDeployment(p,d,'deploymentRemove',signal()),e=>!e.message.includes(credential.token));
  assert.equal(calls.length,1);
 });
}
for(const mode of ['lost','redirect','falseAcknowledgement']){
 test('never replay ambiguous action '+mode,async()=>{
  const {p,d,calls,api,credential}=mock({mode});
  await assert.rejects(api.changeDeployment(p,d,'deploymentRemove',signal()),e=>!e.message.includes(credential.token));
  await assert.rejects(api.changeDeployment(p,d,'deploymentRemove',signal()),/ALREADY_SENT/);
  assert.equal(calls.length,2);
 });
}
test('only cancel in queue/build, back off when state changes',async()=>{
 const {p,d,calls,api}=mock({status:'QUEUED'});
 await assert.rejects(api.changeDeployment(p,d,'deploymentRemove',signal()),/STATE_CHANGED/);
 await api.changeDeployment(p,d,'deploymentCancel',signal());
 assert.equal(calls.filter(x=>x.query.includes('mutation')).length,1);
});
test('closed deadline sends nothing',async()=>{
 const {p,d,calls,api}=mock();
 const c=new AbortController();c.abort();
 await assert.rejects(api.changeDeployment(p,d,'deploymentRemove',c.signal),/NO_ACTIVE_DEADLINE/);
 assert.equal(calls.length,0);
});
test('concurrent same-target actions issue at most one mutation',async()=>{
 const {p,d,calls,api}=mock();
 const r=await Promise.allSettled([
  api.changeDeployment(p,d,'deploymentRemove',signal()),
  api.changeDeployment(p,d,'deploymentRemove',signal()),
 ]);
 assert.equal(r.filter(x=>x.status==='fulfilled').length,1);
 assert.equal(calls.filter(x=>x.query.includes('mutation')).length,1);
});
test('one-instance API smoke may bind only the isolated probe with a fresh deployment ID',async()=>{
 const base=mock(),d={id:id(66),kind:'probe',service:'c8076b3a-d0ff-4cfc-aba1-20b7a4990b50'};
 const p={purpose:'retirement-smoke',run:id(1),project:'5d695e45-30fe-4b08-b0d0-0b0d250937eb',
  environment:'e37d6eca-117c-4468-abd3-a43a1c78324a',environmentName:'qa-stop-2585f7b4',deployments:[d]};
 const credential={...base.credential,environment:p.environment};
 let writes=0;
 const fetchImpl=async(_,r)=>{
  const body=JSON.parse(r.body);
  if(body.query.includes('query Scope'))return {ok:true,json:async()=>({data:{deployments:{
   edges:[{node:{id:d.id,status:'SUCCESS'}}],pageInfo:{hasNextPage:false}}}})};
  writes++;
  return {ok:true,json:async()=>({data:{deploymentRemove:true}})};
 };
 assert.throws(()=>boundApi({plan:{...p,deployments:[{...d,id:'69fc8e8f-3507-4ff7-a28e-93fa59dcc60f'}]},credential,fetchImpl}));
 assert.throws(()=>boundApi({plan:{...p,dbRef:'tpwmcozkzlvolehozzri'},credential,fetchImpl}));
 assert.throws(()=>boundApi({plan:{...p,deployments:[d,d]},credential,fetchImpl}));
 const a=boundApi({plan:p,credential,fetchImpl});
 await a.changeDeployment(p,d,'deploymentRemove',signal());assert.equal(writes,1);
});
