import {browserEvidence} from './browser-evidence.mjs';
const b64=s=>Uint8Array.from(atob(s),ch=>ch.charCodeAt(0));
export async function launchSyntheticQA(code){
 const socketURL=new URL('/qa',location.href);socketURL.protocol='wss:';
 async function open(resolve,reject){
  const ws=new WebSocket(socketURL);
  ws.onopen=()=>resolve(ws);ws.onerror=()=>reject(Error('QA_WSS'));
 }
 let withoutCookie=false;
 try{const denied=await new Promise(open);denied.close();}
 catch{withoutCookie=true;}
 if(!withoutCookie)throw Error('MISSING_COOKIE_ACCEPTED');
 const auth=await fetch('/admit',{method:'POST',body:code});
 if(auth.status!==204)throw Error('QA_AUTH');
 const ws=await new Promise(open);
 const recovery=browserEvidence({evidence:'synthetic',server:'isolated-local',os:'desktop-fixture',network:'unknown',
  peerNetwork:'unknown',scenario:'host-data-stall',routeBefore:'unavailable'},{rev:3,epoch:1});
 try{
  return await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('QA_BROWSER_TIMEOUT')),4000);
   ws.onmessage=async ({data})=>{
    try{
     const evt=JSON.parse(data);
     if(evt.phase==='repaired')return recovery.mark('wssRepairMs');
     if(evt.phase==='switched')return recovery.mark('hostSwitchMs');
     if(evt.phase!=='result')throw Error('QA_PHASE');
     const key=await crypto.subtle.importKey('jwk',evt.key,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
     const ok=await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,b64(evt.signature),new TextEncoder().encode(evt.payload));
     const value=JSON.parse(evt.payload);
     if(!ok||value.rev!==4||value.epoch!==2)throw Error('QA_RECEIPT');
     recovery.mark('firstPlayableMs');clearTimeout(timer);
     resolve({deniedWithoutCookie:withoutCookie,verifiedTransport:ws.url.startsWith('wss:'),
      row:recovery.finish({...value,route:'wss',signedReceiptVerified:ok,clientsAgree:true,scoreCheck:'not-final',appProbes:0,out:'played'})});
    }catch(e){clearTimeout(timer);reject(e);}
   };
   ws.send('RUN');
  });
 }finally{ws.close();}
}
