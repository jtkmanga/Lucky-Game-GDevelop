// QA authority only. A browser may ask for a grace period to deliver via
// WebRTC, but absent positive readiness use WSS immediately.
export function turnRoute(seat,host,epoch,direct,hostAvailable){
 if(!hostAvailable)return 'wss-push';
 if(seat===host)return 'host-control';
 return direct.get(seat)===epoch?'notice-only':'wss-push';
}
