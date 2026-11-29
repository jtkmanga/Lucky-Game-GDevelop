'use strict';
// Imported only by an explicitly authorized operator. No CLI entry point,
// token discovery, environment fallback, create/start or service mutations.
const {pin,GQL}=require('./retirement-review.cjs');
const ENDPOINT='https://backboard.railway.com/graphql/v2';
const ALLOWED={
 deploymentCancel:new Set(['BUILDING','QUEUED']),
 deploymentRemove:new Set(['SUCCESS','SLEEPING']),
};
const PAGE_CAP=30;
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function smokePin(p){
 // The already-reviewed private environment and service may be reused
 // only for a fresh approved attempt, never to replay the previous ID.
 const d=p.deployments?.[0];
 if(!UUID.test(p.run??'')||p.project!=='5d695e45-30fe-4b08-b0d0-0b0d250937eb'||
  p.environment!=='e37d6eca-117c-4468-abd3-a43a1c78324a'||p.environmentName!=='qa-stop-2585f7b4'||
  p.dbRef!==undefined||p.role!==undefined||p.deployments?.length!==1||d?.kind!=='probe'||
  d.service!=='c8076b3a-d0ff-4cfc-aba1-20b7a4990b50'||!UUID.test(d.id??'')||
  d.id==='69fc8e8f-3507-4ff7-a28e-93fa59dcc60f')throw Error('INVALID_SMOKE_SCOPE');
 return Object.freeze({run:p.run,project:p.project,environment:p.environment,
  deployments:[Object.freeze({id:d.id,service:d.service,kind:d.kind})]});
}
function boundApi({plan,credential,fetchImpl=globalThis.fetch}){
 const scope=plan?.purpose==='retirement-smoke'?smokePin(plan):pin(plan);
 if(credential?.kind!=='railway-project-environment'||credential.environment!==scope.environment||
  typeof credential.token!=='string'||!(/^[a-zA-Z0-9_-]{12,256}$/.test(credential.token))||
  typeof fetchImpl!=='function')throw Error('INVALID_PROJECT_CREDENTIAL');
 const token=credential.token;
 const sent=new Set();
 function target(p,d){
  if(p?.run!==scope.run||p?.project!==scope.project||p?.environment!==scope.environment)
   throw Error('UNBOUND_SCOPE');
  const found=scope.deployments.find(x=>x.id===d?.id&&x.service===d?.service&&x.kind===d?.kind);
  if(!found)throw Error('UNBOUND_DEPLOYMENT');
  return found;
 }
 async function gql(query,variables,signal){
  if(!signal||signal.aborted)throw Error('NO_ACTIVE_DEADLINE');
  let r;
  try{
   r=await fetchImpl(ENDPOINT,{method:'POST',redirect:'error',signal,headers:{
    'Content-Type':'application/json','Project-Access-Token':token,
   },body:JSON.stringify({query,variables})});
  }catch{throw Error('PROVIDER_TRANSPORT_UNCONFIRMED');}
  if(!r?.ok||r.redirected)throw Error('PROVIDER_HTTP_UNCONFIRMED');
  let body;
  try{body=await r.json();}catch{throw Error('PROVIDER_INVALID_JSON');}
  // Partial GraphQL data is not proof. Do not log error messages that can
  // contain reflected input or credential fragments.
  if(!body?.data||Object.hasOwn(body,'errors'))throw Error('PROVIDER_GRAPHQL_UNCONFIRMED');
  return body.data;
 }
 async function membership(p,d,signal){
  const t=target(p,d);
  const data=await gql(GQL.scopeRead,{input:{projectId:scope.project,
   serviceId:t.service,environmentId:scope.environment},first:PAGE_CAP},signal);
  const rs=data.deployments;
  if(!Array.isArray(rs?.edges)||rs.edges.length>PAGE_CAP||rs.pageInfo?.hasNextPage!==false)
   throw Error('PROVIDER_MEMBERSHIP_INCOMPLETE');
  const rows=rs.edges.map(x=>x?.node);
  if(rows.some(x=>typeof x?.id!=='string'||typeof x?.status!=='string')||
     new Set(rows.map(x=>x.id)).size!==rows.length)throw Error('PROVIDER_MEMBERSHIP_AMBIGUOUS');
  const match=rows.find(x=>x.id===t.id);
  if(!match)throw Error('PROVIDER_TARGET_NOT_LISTED');
  return match.status;
 }
 async function changeDeployment(p,d,op,signal){
  const t=target(p,d);
  if(!Object.hasOwn(ALLOWED,op))throw Error('DISALLOWED_OPERATION');
  const key=t.id+':'+op;
  if(sent.has(key))throw Error('ALREADY_SENT_READBACK_ONLY');
  const status=await membership(p,t,signal); // re-check immediately before mutation
  if(!ALLOWED[op].has(status))throw Error('DEPLOYMENT_STATE_CHANGED');
  if(sent.has(key))throw Error('ALREADY_SENT_READBACK_ONLY');
  sent.add(key); // never replay even on timeout, fail after provider apply, etc.
  const result=await gql(GQL[op],{id:t.id},signal);
  if(result[op]!==true)throw Error('PROVIDER_MUTATION_UNCONFIRMED');
  return {sent:true}; // not removal proof; independent readback is required
 }
 return {membership,changeDeployment};
}
module.exports={boundApi};
