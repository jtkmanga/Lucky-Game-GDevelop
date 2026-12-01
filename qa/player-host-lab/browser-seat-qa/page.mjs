import '/rules.js';
import {routeMeter} from './route-meter.mjs';
import {trickle} from './trickle.mjs';
import {decode} from '../packed-receipt.mjs';
import {apply} from '../protocol.mjs';
import {browserEvidence} from '../v11/browser-evidence.mjs';
const rules=globalThis.LuckyRules;
const byte=s=>Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),x=>x.charCodeAt(0));
const routeFor=seat=>{const url=new URL('/game/'+seat,location.href);url.protocol='wss:';return url;};
export async function connect(invite=null,{mobile=false,stun=null,singleAttempt=false}={}){
 let preferred=sessionStorage.getItem('lucky-qa-seat');
 if(invite){
  const auth=await fetch('/admit',{method:'POST',body:invite});
  if(auth.status!==204)throw Error('ADMIT_'+auth.status);
  preferred=auth.headers.get('X-Lucky-QA-Seat');
  if(!/^[0-3]$/.test(preferred??''))throw Error('SEAT_SCOPE');
  sessionStorage.setItem('lucky-qa-seat',preferred);
 }
 const retryable=/^[0-3]$/.test(preferred??'');
 async function openSeat(){
 const ws=new WebSocket(routeFor(preferred));
 const pendingEvents=[];let hasReady=false;
 const ready=await new Promise((resolve,reject)=>{
  const tid=setTimeout(()=>{ws.close();reject(Error('READY_TIMEOUT'));},3500);
  ws.onerror=()=>{clearTimeout(tid);ws.close();reject(Error('WS_OPEN'));};
  ws.onmessage=({data})=>{const r=JSON.parse(data);if(r.type==='ready'){hasReady=true;clearTimeout(tid);resolve(r);}else if(hasReady)pendingEvents.push({data});};
 });
 return {ws,ready,pendingEvents};
 }
 let result;
 const maxAttempts=retryable&&!singleAttempt?3:1;
 for(let attempt=0;attempt<maxAttempts;attempt++){
  try{result=await openSeat();break;}catch(e){if(attempt===maxAttempts-1)throw e;await new Promise(r=>setTimeout(r,450*(attempt+1)));}
 }
 const {ws,ready,pendingEvents}=result;
 const key=await crypto.subtle.importKey('jwk',ready.key,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 const meter=routeMeter(ready.seat);let active=ready.active, chain=Promise.resolve(), negotiated=-1;
 const queue=new Map(),peerLinks=new Map(),pending=new Map();
 let id=0,state=ready.state,appOn=true,moved=null,evidence,verified=false,appProbes=0,lastFailure=null;
 ws.addEventListener('close',()=>{
  closeRtc();
  for(const p of queue.values()){clearTimeout(p.t);p.reject(Error('WS_CLOSED'));}
  queue.clear();
 });
 ws.onmessage=({data})=>{
  const msg=JSON.parse(data);
  if(mobile&&msg.type==='armed'){state=msg.state;active=true;negotiate();return;}
  if(mobile&&msg.type==='turn-notice'){notice(msg);return;}
  if(msg.type==='probe'){if(appOn){appProbes++;ws.send(JSON.stringify({op:'probe',nonce:msg.nonce}));}return;}
  if(msg.type==='signal'){void signalMessage(msg.message).catch(e=>{lastFailure=e.message;});return;}
  if(msg.type==='ice'){void remoteIce(msg.message).catch(e=>{lastFailure=e.message;});return;}
  if(msg.type==='migration'){closeRtc();moved=msg;evidence?.mark('hostSwitchMs');if(mobile)enqueue(async()=>{await recover();negotiate();});return;}
  const p=queue.get(msg.id);if(!p)return;queue.delete(msg.id);clearTimeout(p.t);
  msg.error?p.reject(Error(msg.error)):p.resolve(msg.value);
 };
 const rpc=(op,fields={})=>new Promise((resolve,reject)=>{
  if(ws.readyState!==WebSocket.OPEN)return reject(Error('WS_CLOSED'));
  const current=++id,t=setTimeout(()=>{queue.delete(current);reject(Error('RPC_TIMEOUT'));},2800);
  queue.set(current,{t,resolve,reject});
  ws.send(JSON.stringify({op,id:current,...fields}));
 });
 async function accept(value){
  const e=await decode(ready.ctx,byte(value),key);
  state=apply(rules,state,e);verified=true;return state.rev;
 }
 function closeRtc(){
  for(const p of peerLinks.values())p.ice.close();
  peerLinks.clear();pending.clear();
 }
 async function remoteIce(m){
  if(m.epoch!==state.epoch||moved&&m.epoch<moved.epoch)return;
  const link=peerLinks.get(m.from);
  if(link)return link.ice.receive(m.ice);
  const q=pending.get(m.from)??[];
  if(q.length>=32)throw Error('ICE_BOUNDED');
  q.push(m.ice);pending.set(m.from,q);
 }
 function getLink(n,attach){
  const discovery=stun??ready.stun;
  const pc=new RTCPeerConnection({iceServers:discovery?[{urls:discovery}]:[]});const epoch=state.epoch, item={pc,dc:null,
   ice:trickle(pc,{epoch,activeEpoch:()=>moved?.epoch??state.epoch,
    sendIce:ice=>rpc('ice',{message:{to:n,epoch,ice}}),onError:e=>{lastFailure=e.message;}})};
  if(peerLinks.has(n))throw Error('ICE_LINK_EXISTS');
  peerLinks.set(n,item);
  for(const c of pending.get(n)??[])void item.ice.receive(c).catch(e=>{lastFailure=e.message;});pending.delete(n);
  const bind=dc=>{
   item.dc=dc;
   const mark=open=>{if(mobile&&n===state.host&&n!==ready.seat&&state.epoch===epoch&&ws.readyState===1)void rpc('path',{epoch,open}).catch(()=>{});};
   dc.onopen=()=>mark(true);dc.onclose=()=>mark(false);if(dc.readyState==='open')mark(true);
   dc.onmessage=e=>{
   if(mobile)enqueue(()=>traffic(e.data,'p2p'));
   else void accept(e.data).catch(e=>{lastFailure=e.message;});
  };};
  if(attach)bind(pc.createDataChannel('lucky-qa-receipt',{ordered:true}));else pc.ondatachannel=e=>bind(e.channel);
  return item;
 }
 async function signalMessage(m){
  if(m.epoch!==state.epoch)return;
  if(m.type==='offer'){
   const {pc,ice}=getLink(m.from,false);
   await ice.remote({type:m.type,sdp:m.sdp});
   await ice.publish(await pc.createAnswer(),desc=>rpc('signal',{description:{...desc,to:m.from,epoch:m.epoch}}));
  }else if(m.type==='answer'){
   const p=peerLinks.get(m.from);if(!p)return;
   await p.ice.remote({type:m.type,sdp:m.sdp});
  }
 }

 async function connectPeer(n){
   const epoch=state.epoch,{pc,ice}=getLink(n,true);
   await ice.publish(await pc.createOffer(),desc=>rpc('signal',{description:{...desc,to:n,epoch}}));
 }
 async function recover(){
   const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([state.deadline,state.game]))));
   const tag=Array.from(hash.subarray(0,16),i=>i.toString(16).padStart(2,'0')).join('');
   const next=await rpc('state',{rev:state.rev,epoch:state.epoch,tag});
   if(next.game){
    if(next.room!==state.room||next.epoch<state.epoch||next.rev<state.rev)throw Error('SNAPSHOT_REWIND');
    state=next;meter.snapshot(next);return 'full';
   }
   if(next.room!==state.room||next.rev!==state.rev||next.epoch!==state.epoch+1)throw Error('MIGRATION_SEQUENCE');
   state={...state,epoch:next.epoch,host:next.host};return 'compact';
 }
 function enqueue(fn){chain=chain.then(fn).catch(e=>{lastFailure=e.message;});return chain;}
 async function traffic(packet,route,delivery,arrivedAt){
   const e=await decode(ready.ctx,byte(packet),key);
   if(e.epoch!==state.epoch||e.rev!==state.rev+1)return false;
   state=apply(rules,state,e);meter.received(e,route,delivery,arrivedAt);return true;
 }
 function negotiate(){
   if(!active||state.host!==ready.seat||negotiated===state.epoch)return;
   negotiated=state.epoch;
   for(const i of [0,1,2,3].filter(i=>i!==ready.seat))void connectPeer(i).catch(e=>{lastFailure=e.message;});
 }
 function notice(msg){
   const arrivedAt=performance.now();
   meter.notice(msg);
   if(msg.packet){
    enqueue(async()=>{
     if(msg.epoch<state.epoch||msg.rev<=state.rev)return;
     if(msg.epoch!==state.epoch||msg.rev!==state.rev+1){await recover();negotiate();return;}
     if(await traffic(msg.packet,'wss','push',arrivedAt)&&msg.host===ready.seat){
      for(const p of peerLinks.values())if(p.dc?.readyState==='open'){
       try{p.dc.send(msg.packet);}catch{/* peer will use WSS after grace */}
      }
     }
    });
    return;
   }
   setTimeout(()=>enqueue(async()=>{
    if(msg.epoch<state.epoch||state.rev>=msg.rev)return;
    if(msg.epoch!==state.epoch||state.rev+1!==msg.rev){await recover();negotiate();return;}
    try{
     meter.repairRequested(msg);
     const value=await rpc('repair',{rev:state.rev,epoch:state.epoch});
     await traffic(value,'wss','repair');
    }catch(e){
     if(e.message!=='REPAIR_RANGE')throw e;
     await recover();negotiate();
    }
   }),240);
 }
 for(const evt of pendingEvents)ws.onmessage(evt);
 if(mobile&&active)negotiate();
 return {
  seat:ready.seat,state:()=>state,moved:()=>moved,err:()=>lastFailure,roomActive:()=>active,routeReport:()=>meter.report(),
  timingReport:()=>meter.timing(),rendered:rev=>meter.rendered(rev),
  usable:()=>ws.readyState===WebSocket.OPEN,
  close(){ws.close();closeRtc();},off(){appOn=false;},
  connectPeer,
  rtcFacts(){
   return [...peerLinks.values()].map(({pc,dc})=>({
    gathering:pc.iceGatheringState,connection:pc.iceConnectionState,channel:dc?.readyState??'absent',
    localCandidateCount:(pc.localDescription?.sdp.match(/^a=candidate:/mg)??[]).length
   }));
  },
  open(n){return peerLinks.get(n)?.dc?.readyState==='open';},
  forward(n,b){const dc=peerLinks.get(n)?.dc;if(!dc||dc.readyState!=='open')throw Error('DC_NOT_OPEN');dc.send(b);},
  roll:()=>rpc('roll',{rev:state.rev,epoch:state.epoch}),
  play:()=>rpc('play',{rev:state.rev,epoch:state.epoch}),
  accept,
  async repair(){const b=await rpc('repair',{rev:state.rev,epoch:state.epoch});await accept(b);evidence?.mark('wssRepairMs');return b;},
  recover,
  begin(){verified=false;appProbes=0;evidence=browserEvidence({evidence:'synthetic',server:'isolated-local',os:'desktop-fixture',network:'unknown',
   peerNetwork:'unknown',scenario:'host-data-stall',routeBefore:'unknown'},{rev:state.rev,epoch:state.epoch});},
  markPlayable(){evidence?.mark('firstPlayableMs');},
  report(agree){return evidence.finish({route:'wss',rev:state.rev,epoch:state.epoch,signedReceiptVerified:verified,
   clientsAgree:agree,scoreCheck:'not-final',appProbes,out:'played'});}
 };
}
