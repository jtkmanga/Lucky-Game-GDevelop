import '/rules.js';
import {decode} from '../packed-receipt.mjs';
import {apply} from '../protocol.mjs';
import {browserEvidence} from '../v11/browser-evidence.mjs';
const rules=globalThis.LuckyRules;
const byte=s=>Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),x=>x.charCodeAt(0));
const route=new URL('/game',location.href);route.protocol='wss:';
export async function connect(invite=null){
 if(invite){
  const auth=await fetch('/admit',{method:'POST',body:invite});
  if(auth.status!==204)throw Error('ADMIT_'+auth.status);
 }
 const ws=new WebSocket(route);
 const ready=await new Promise((resolve,reject)=>{
  const tid=setTimeout(()=>reject(Error('READY_TIMEOUT')),3500);
  ws.onerror=()=>{clearTimeout(tid);reject(Error('WS_OPEN'));};
  ws.onmessage=({data})=>{const r=JSON.parse(data);if(r.type==='ready'){clearTimeout(tid);resolve(r);}};
 });
 const key=await crypto.subtle.importKey('jwk',ready.key,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 const queue=new Map(),peerLinks=new Map();
 let id=0,state=ready.state,appOn=true,moved=null,evidence,verified=false,appProbes=0,lastFailure=null;
 ws.onmessage=({data})=>{
  const msg=JSON.parse(data);
  if(msg.type==='probe'){if(appOn){appProbes++;ws.send(JSON.stringify({op:'probe',nonce:msg.nonce}));}return;}
  if(msg.type==='signal'){void signalMessage(msg.message).catch(e=>{lastFailure=e.message;});return;}
  if(msg.type==='migration'){moved=msg;evidence?.mark('hostSwitchMs');return;}
  const p=queue.get(msg.id);if(!p)return;queue.delete(msg.id);clearTimeout(p.t);
  msg.error?p.reject(Error(msg.error)):p.resolve(msg.value);
 };
 const rpc=(op,fields={})=>new Promise((resolve,reject)=>{
  const current=++id,t=setTimeout(()=>{queue.delete(current);reject(Error('RPC_TIMEOUT'));},2800);
  queue.set(current,{t,resolve,reject});
  ws.send(JSON.stringify({op,id:current,...fields}));
 });
 async function accept(value){
  const e=await decode(ready.ctx,byte(value),key);
  state=apply(rules,state,e);verified=true;return state.rev;
 }
 async function setLocal(p,d){
  await p.setLocalDescription(d);
  for(let i=0;p.iceGatheringState!=='complete'&&i<40;i++)await new Promise(r=>setTimeout(r,25));
  return p.localDescription.toJSON();
 }
 function getLink(n,attach){
  const pc=new RTCPeerConnection({iceServers:[]});const item={pc,dc:null};peerLinks.set(n,item);
  const bind=dc=>{item.dc=dc;dc.onmessage=e=>{void accept(e.data).catch(e=>{lastFailure=e.message;});};};
  if(attach)bind(pc.createDataChannel('lucky-qa-receipt',{ordered:true}));else pc.ondatachannel=e=>bind(e.channel);
  return item;
 }
 async function signalMessage(m){
  if(m.epoch!==state.epoch)return;
  if(m.type==='offer'){
   const {pc}=getLink(m.from,false);
   await pc.setRemoteDescription({type:m.type,sdp:m.sdp});
   const desc=await setLocal(pc,await pc.createAnswer());
   if(state.epoch!==m.epoch)return;
   await rpc('signal',{description:{...desc,to:m.from,epoch:m.epoch}});
  }else if(m.type==='answer'){
   const p=peerLinks.get(m.from);if(!p)return;
   await p.pc.setRemoteDescription({type:m.type,sdp:m.sdp});
  }
 }

 return {
  seat:ready.seat,state:()=>state,moved:()=>moved,err:()=>lastFailure,
  close(){ws.close();for(const p of peerLinks.values())p.pc.close();},off(){appOn=false;},
  async connectPeer(n){
   const epoch=state.epoch,{pc}=getLink(n,true), desc=await setLocal(pc,await pc.createOffer());
   if(state.epoch!==epoch)throw Error('SIGNAL_EPOCH');
   await rpc('signal',{description:{...desc,to:n,epoch}});
  },
  rtcFacts(){
   return [...peerLinks.values()].map(({pc,dc})=>({
    gathering:pc.iceGatheringState, connection:pc.iceConnectionState, channel:dc?.readyState??'absent',
    localCandidateCount:(pc.localDescription?.sdp.match(/^a=candidate:/mg)??[]).length
   }));
  },
  open(n){return peerLinks.get(n)?.dc?.readyState==='open';},
  forward(n,b){const dc=peerLinks.get(n)?.dc;if(!dc||dc.readyState!=='open')throw Error('DC_NOT_OPEN');dc.send(b);},
  roll:()=>rpc('roll',{rev:state.rev,epoch:state.epoch}),
  accept,
  async repair(){const b=await rpc('repair',{rev:state.rev,epoch:state.epoch});await accept(b);evidence?.mark('wssRepairMs');return b;},
  async recover(){
   const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([state.deadline,state.game]))));
   const tag=Array.from(hash.subarray(0,16),i=>i.toString(16).padStart(2,'0')).join('');
   const next=await rpc('state',{rev:state.rev,epoch:state.epoch,tag});
   if(next.game){state=next;return 'full';}
   if(next.room!==state.room||next.rev!==state.rev||next.epoch!==state.epoch+1)throw Error('MIGRATION_SEQUENCE');
   state={...state,epoch:next.epoch,host:next.host};return 'compact';
  },
  begin(){verified=false;appProbes=0;evidence=browserEvidence({evidence:'synthetic',server:'isolated-local',os:'desktop-fixture',network:'unknown',
   peerNetwork:'unknown',scenario:'host-data-stall',routeBefore:'unknown'},{rev:state.rev,epoch:state.epoch});},
  markPlayable(){evidence?.mark('firstPlayableMs');},
  report(agree){return evidence.finish({route:'wss',rev:state.rev,epoch:state.epoch,signedReceiptVerified:verified,
   clientsAgree:agree,scoreCheck:'not-final',appProbes,out:'played'});}
 };
}
