// Not authorized or provisioned by this launcher. Approved isolated Railway
// service only; provider-level stop and cleanup remain mandatory.
import {pilotScope} from './pilot-scope.mjs';
const scope=pilotScope(process.env);
const {boot}=await import('./server.mjs');
const instance=await boot({operator:true,scope});
const stop=async()=>{try{await instance.close();}finally{process.exit(0);}};
process.once('SIGTERM',stop);process.once('SIGINT',stop);
setTimeout(stop,Math.max(1,scope.expires-Date.now()));
