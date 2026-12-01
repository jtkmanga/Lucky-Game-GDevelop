// Not authorized or provisioned by this launcher. Approved isolated Railway
// service only; provider-level stop and cleanup remain mandatory.
import {createHash} from 'node:crypto';
import {wanScope} from './wan-identity.mjs';
import {pilotScope} from './pilot-scope.mjs';
const scope=pilotScope(process.env);
const wan=wanScope(process.env,process.env.QA_SERVICE_ID);
if(wan&&wan.codes.some((v,i)=>createHash('sha256').update(v).digest('hex')!==scope.hashes[i]))throw Error('QA_WAN_MISMATCH');
const {boot}=await import('./server.mjs');
const instance=await boot({operator:true,scope,wan,wssOnly:process.env.QA_WSS_ONLY==='1'});
const stop=async()=>{try{await instance.close();}finally{process.exit(0);}};
process.once('SIGTERM',stop);process.once('SIGINT',stop);
setTimeout(stop,Math.max(1,scope.expires-Date.now()));
