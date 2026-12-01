// Report actual verified receipt delivery per non-host seat, not candidate availability.
export function routeMeter(seat){
 const entries=new Map();
 const id=({epoch,rev})=>epoch+':'+rev;
 function row(e){
  if(!Number.isSafeInteger(e.rev)||e.rev<1||!Number.isSafeInteger(e.epoch)||e.epoch<1)throw Error('ROUTE_REV');
  const k=id(e);
  if(!entries.has(k)){if(entries.size>=500)throw Error('QA_LIMIT');entries.set(k,{notice:false,route:null,rev:e.rev,epoch:e.epoch,snapshot:false});}
  return entries.get(k);
 }
 return {
  notice(e){if(e.host!==seat)row(e).notice=true;},
  received(e,route){if(!['p2p','wss'].includes(route))throw Error('ROUTE_TYPE');const r=row(e);r.route??=route;},
  snapshot(e){for(const r of entries.values())if(r.notice&&r.route===null&&r.rev<=e.rev&&r.epoch<=e.epoch)r.snapshot=true;},
  report(){
   let p2p=0,wss=0,missing=0,snapshot=0;
   for(const r of entries.values())if(r.notice){if(r.route==='p2p')p2p++;else if(r.route==='wss')wss++;else if(r.snapshot)snapshot++;else missing++;}
   const verified=p2p+wss;
   return {p2p,wss,missing,snapshot,expected:verified+missing+snapshot,p2pShare:verified?p2p/verified:null};
  }
 };
}
