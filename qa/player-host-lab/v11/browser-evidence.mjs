import {acceptEvidence} from '../v10/mobile-evidence.mjs';

// Browser-side adapter: timestamps come from its own monotonic clock.
// Callers must verify the receipt and seat agreement separately before finalizing.
export function browserEvidence(meta,before,clock=()=>performance.now()){
 const t0=clock(), stamps=new Map();
 const marks=['wssRepairMs','hostSwitchMs','firstPlayableMs','rtcRestoredMs'];
 return Object.freeze({
  mark(k){
   if(!marks.includes(k))throw Error('EVIDENCE_MARK');
   if(!stamps.has(k))stamps.set(k,Math.round((clock()-t0)*100)/100);
  },
  finish(after){
   return acceptEvidence({...meta,clock:'observer-monotonic',revBefore:before.rev,epochBefore:before.epoch,
    ...Object.fromEntries(marks.map(k=>[k,stamps.get(k)??null])),
    routeAfter:after.route,revAfter:after.rev,epochAfter:after.epoch,signedReceiptVerified:after.signedReceiptVerified,
    clientsAgree:after.clientsAgree,scoreCheck:after.scoreCheck,appProbes:after.appProbes,out:after.out});
  }
 });
}

// Export from an explicit operator action; no automatic upload nor stored IP/SDP/token.
export function downloadEvidence(row){
 const {verifiedPlayed,...input}=row;
 const data=acceptEvidence(input);
 const href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'}));
 const a=document.createElement('a');a.href=href;a.download='lucky-qa-evidence.json';a.click();
 setTimeout(()=>URL.revokeObjectURL(href),1200);
}
