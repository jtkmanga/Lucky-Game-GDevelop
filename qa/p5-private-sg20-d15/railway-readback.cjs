'use strict';
// Normalizes observed connector data. No network calls, no write methods.
function array(v){if(!Array.isArray(v))throw Error('INCOMPLETE_PROVIDER_READBACK');return v;}
function one(values,p){const found=array(values).filter(p);if(found.length!==1)throw Error('PROVIDER_ID_NOT_UNIQUE');return found[0];}
function inventory(snapshot){
 const {description:d,runtime:r,domains,serviceStatus}=snapshot;
 if(d?.environment?.id!==r?.environment?.id||d?.environment?.name!==r?.environment?.name||
    !d?.environment?.id||!d?.project?.id)throw Error('ENVIRONMENT_IDENTITY_DRIFT');
 const services=array(d.services).map(x=>{
  const y=one(r.services,z=>z.serviceId===x.id);
  const n=one(domains,z=>z.service?.id===x.id&&z.environment?.id===d.environment.id);
  const q=one(serviceStatus,z=>z?.service?.id===x.id&&z?.environment?.id===d.environment.id);
  if(n.environment.name!==d.environment.name||q.environment.name!==d.environment.name||
   x.state!=='live'||q.service.state!=='live'||q.staged!==null)throw Error('SERVICE_READBACK_DRIFT');
  const http=array(n.customDomains).length+array(n.serviceDomains).length;
  if(http!==array(q.domains?.customDomains).length+array(q.domains?.serviceDomains).length)
   throw Error('DOMAIN_STATUS_DRIFT');
  const tcp=array(q.tcpProxies).length;
  const live=array(y.activeDeployments);
  const replicas=y.replicaStatus?.running;
  // No absence-to-zero inference for a service that has a live deployment.
  const running=Number.isInteger(replicas)?replicas:
   live.length===0&&y.state==='offline'?0:null;
  return {id:x.id,latest:x.latestDeployment?.id??null,
   desiredReplicas:x.numReplicas, running,active:live.map(z=>z.id),
   publicRoutes:http+tcp};
 });
 if(new Set(services.map(s=>s.id)).size!==services.length||
  array(r.services).length!==services.length||array(domains).length!==services.length||array(serviceStatus).length!==services.length||
  r.summary?.totalServices!==services.length)throw Error('PARTIAL_ENVIRONMENT_INVENTORY');
 return {project:d.project.id,environment:d.environment.id,environmentName:d.environment.name,
  pendingWork:Math.max(array(r.pendingWork).length,d.staged===null?0:1),
  services,activeDeployments:services.flatMap(x=>x.active),
  publicRoutes:services.reduce((a,b)=>a+b.publicRoutes,0)};
}
function deploymentObservation(snapshot, serviceId, deploymentId, deployments){
 const x=inventory(snapshot);
 const s=one(x.services,z=>z.id===serviceId);
 const item=one(deployments,z=>z.id===deploymentId&&z.environmentId===x.environment&&z.serviceId===serviceId);
 return {id:item.id,project:x.project,environment:x.environment,service:serviceId,status:item.status,
  // When another deployment is present, the service-level count does not
  // prove anything about this exact deployment; refuse to invent a count.
  runningReplicas:s.active.some(id=>id!==deploymentId)?null:s.running,
  activeExact:s.active.includes(deploymentId)};
}
module.exports={inventory,deploymentObservation};
