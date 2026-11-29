'use strict';
// Hosted-connection adapter for future launcher. It has no entrypoint,
// account lookup, deployment side effects or credential fallback.
const {plan}=require('./pooler-preflight.cjs');
const {expected,proveStartup}=require('./startup-admission.cjs');
async function verifyManagedStartup({manifest,dsn,caPem,Client}){
 const e=expected(manifest);
 const p=plan({dsn,role:e.role,caPem});
 if(typeof Client!=='function')throw Error('SGSOAK_CLIENT_REQUIRED');
 const client=new Client(p.params);
 try{
  try{await client.connect();}catch{throw Error('SGSOAK_MANAGED_CONNECT_FAILED');}
  const stream=client.connection?.stream;
  if(stream?.encrypted!==true||stream?.authorized!==true||stream?.servername!==p.params.host)
   throw Error('SGSOAK_MANAGED_TLS_NOT_VERIFIED');
  const verified=await proveStartup(client,manifest);
  await client.end();
  return verified;
 }catch(error){
  try{await client.end();}catch{}
  if(/^SGSOAK_[A-Z_]+$/.test(error?.message??''))throw error;
  throw Error('SGSOAK_MANAGED_READBACK_FAILED');
 }
}
module.exports={verifyManagedStartup};
