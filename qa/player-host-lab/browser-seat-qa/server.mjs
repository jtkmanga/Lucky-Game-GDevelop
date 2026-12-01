// Four-seat disposable loopback fixture, never deployed by this module.
import https from 'node:https';
import http from 'node:http';
import {once} from 'node:events';
import {randomBytes,createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {createRoom,makeSerial} from '../v2/host-authority.mjs';
import {outputAllowance} from './pilot-output-cap.mjs';
import {routeDescription,routeCandidate,pairGeneration} from './signal-scope.mjs';
import {turnRoute} from './delivery-route.mjs';
import {wanVerifier,networkPrefix} from './wan-identity.mjs';
import {digest} from '../v9/common.mjs';
const require=createRequire(import.meta.url),rules=require(process.env.LUCKY_RULES_PATH);
const {WebSocketServer}=require(process.env.LUCKY_WS_PATH??'ws');
const token=()=>randomBytes(24).toString('hex');
export async function boot({operator=false,scope=null,labDenyFirstSeat=null,labAutoHostLoss=false,labDropFirstDirect=false,labDisconnectAfterFirst=false,labOfflineSeatMs=0,labSuppressPong=false,labExternalStun=false,wan=null,wssOnly=false}={}){
 if(scope&&(labDenyFirstSeat!==null||labAutoHostLoss||labDropFirstDirect||labDisconnectAfterFirst||labOfflineSeatMs||labSuppressPong||labExternalStun))throw Error('LAB_ONLY');
 const key=scope?null:await readFile(process.env.LUCKY_LAB_TLS_KEY),cert=scope?null:await readFile(process.env.LUCKY_LAB_TLS_CERT);
 const lifespan=scope?.ttl??90000;
 let start=null;
 const room=await createRoom({rules,room:'browser-free4-qa',members:['qa-a','qa-b','qa-c','qa-d'],
  leaseMs:scope?6500:1600,progressLeaseMs:scope?5200:720,allowWssQuorum:operator,mono:()=>start===null?0:performance.now()-start,rng:x=>x===6?2:17});
 const invitations=new Map(), sessions=new Map(), peers=new Map(), claims=[];
 for(const [i,uid] of ['qa-a','qa-b','qa-c','qa-d'].entries()){
  invitations.set(scope?scope.hashes[i]:token(),i);claims[i]=await room.join(uid);
 }
 const assetPaths={
  '/browser-seat-qa/trickle.mjs':new URL('./trickle.mjs',import.meta.url),
  '/browser-seat-qa/page.mjs':new URL('./page.mjs',import.meta.url),
  '/v11/browser-evidence.mjs':new URL('../v11/browser-evidence.mjs',import.meta.url),
  '/v10/mobile-evidence.mjs':new URL('../v10/mobile-evidence.mjs',import.meta.url),
  '/packed-receipt.mjs':new URL('../packed-receipt.mjs',import.meta.url),
  '/protocol.mjs':new URL('../protocol.mjs',import.meta.url),
 };
 for(const name of ['operator.html','operator.css','operator.mjs','route-meter.mjs','signal-scope.mjs','resume-retry.mjs'])assetPaths['/browser-seat-qa/'+name]=new URL('./'+name,import.meta.url);
 for(const [path,url] of Object.entries(assetPaths))assetPaths[path]=await readFile(url);
 assetPaths['/rules.js']=await readFile(process.env.LUCKY_RULES_PATH);
 const generations=[0,0,0,0];
 const lastPing=new WeakMap(), lastPong=new WeakMap();
 let labSeatOfflineUntil=0, labSilentSocket=null;
 const deliveryReady=new Map(), flow=makeSerial();
 let forceWss=false, frozenHost=null;
 let origin=scope?.origin, stopped=false, host=0, epoch=1, challenge=null, lastAck=0, busy=false, fatal;
 const metrics={admitted:0,denied:0,rolls:0,repairs:0,compact:0,full:0,migrations:0,probeAck:0,pongs:0,signals:0,iceSignals:0,pushed:0,notices:0,staleSockets:0,labOfflineDenials:0,peerRejoins:0};
 const allowance=scope?outputAllowance(8_000_000,()=>{
   stopped=true;
   for(const p of peers.values())p.terminate();
   server.closeAllConnections();
   setImmediate(()=>process.kill(process.pid,'SIGTERM'));
 }):null;
 const verifyWan=wan?wanVerifier(wan):null, wanNetworks=new Map(), wanClaimed=new Set();
 const reserve=n=>!allowance||allowance.claim(n);
 const emit=(ws,data)=>{const body=JSON.stringify(data);if(ws.readyState===1&&reserve(Buffer.byteLength(body)+256))ws.send(body);};
 const request=async(req,res)=>{
  if(stopped)return req.socket.destroy();
  const end=res.end.bind(res);
  res.end=(body,...args)=>reserve(2048+(body?Buffer.byteLength(body):0))?end(body,...args):req.socket.destroy();
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if(req.method==='GET'&&req.url==='/healthz')return res.writeHead(stopped?503:200).end(stopped?'closed':'ok');
  if(operator&&req.method==='GET'&&req.url==='/')return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(assetPaths['/browser-seat-qa/operator.html']);
  if(req.method==='GET'&&req.url==='/')return res.writeHead(200,{'Content-Type':'text/html'}).end('<title>Lucky QA</title><main>Private loopback test</main>');
  if(req.method==='GET'&&Object.hasOwn(assetPaths,req.url))return res.writeHead(200,{'Content-Type':req.url.endsWith('.css')?'text/css; charset=utf-8':'text/javascript'}).end(assetPaths[req.url]);
  if(verifyWan&&req.method==='POST'&&/^\/wan\/(host|peer|check)$/.test(req.url)){
   const role=req.url.split('/')[2];
   try{await verifyWan(req.headers.authorization);}catch{return res.writeHead(403).end();}
   if(stopped)return res.writeHead(410).end();
   const body=value=>res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(value));
   if(role==='check'){
    const a=wanNetworks.get('host'),b=wanNetworks.get('peer');
    return body({distinctIpv4Prefixes:!a||!b?null:a!==b});
   }
   if(wanClaimed.has(role))return res.writeHead(409).end();
   wanClaimed.add(role);
   wanNetworks.set(role,networkPrefix(req.headers['x-real-ip']));
   return body((role==='host'?[0,2,3]:[1]).map(i=>({seat:i,code:wan.codes[i]})));
  }
  if(req.method==='POST'&&req.url==='/admit'&&req.headers.origin===origin&&!stopped){
   let body='';for await(const b of req){body+=b;if(body.length>48)return res.writeHead(413).end();}
   const code=scope?createHash('sha256').update(body).digest('hex'):body;
   if(/^[0-9a-f]{48}$/.test(body)&&invitations.has(code)){
    const seat=invitations.get(code);invitations.delete(code);const session=token();
    sessions.set(session,{seat,expiry:performance.now()+lifespan});
    return res.writeHead(204,{'X-Lucky-QA-Seat':String(seat),'Set-Cookie':'__Host-luckyQA-'+seat+'='+session+'; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age='+Math.floor(lifespan/1000)}).end();
   }
  }
  res.writeHead(403).end();
 };
 const server=scope?http.createServer(request):https.createServer({key,cert},request);
 server.requestTimeout=6000;server.headersTimeout=5000;
 function publish(packet,state){
   const ready=!wssOnly&&!forceWss&&state.host!==frozenHost&&peers.get(state.host)?.readyState===1;
   const event={type:'turn-notice',epoch:state.epoch,rev:state.rev,host:ready?state.host:-1};
   const encoded=Buffer.from(packet).toString('base64url');
   for(const [seat,p] of peers){
    const path=labDropFirstDirect&&ready&&state.rev===1&&seat===2?'notice-only':turnRoute(seat,state.host,state.epoch,deliveryReady,ready);
    if(path==='wss-push')metrics.pushed++;
    if(path==='notice-only')metrics.notices++;
    emit(p,path==='notice-only'?event:{...event,packet:encoded});
   }
 }
 const wss=new WebSocketServer({noServer:true,maxPayload:32768,perMessageDeflate:false});
 server.on('upgrade',(req,socket,head)=>{
  if(!reserve(4096))return socket.destroy();
  const target=req.url?.match(/^\/game\/([0-3])$/)?.[1];
  const cookies=(req.headers.cookie??'').split(/;\s*/);
  const prefix='__Host-luckyQA-'+target+'=';
  const matches=cookies.filter(x=>x.startsWith(prefix));
  const id=matches.length===1?matches[0].slice(prefix.length):null,session=sessions.get(id);
  if(stopped||target==null||req.headers.origin!==origin||!session||session.seat!==Number(target)||session.expiry<=performance.now()||peers.has(session.seat)){
   metrics.denied++;socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return;
  }
  const seat=session.seat,claim=claims[seat];
  if(seat===3&&performance.now()<labSeatOfflineUntil){metrics.labOfflineDenials++;socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');return;}
  if(seat===labDenyFirstSeat){labDenyFirstSeat=null;metrics.denied++;socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');return;}
  wss.handleUpgrade(req,socket,head,async ws=>{
   const generation=++generations[seat];
   if(generation>1){metrics.peerRejoins++;deliveryReady.delete(seat);if(seat===host)deliveryReady.clear();}
   peers.set(seat,ws);lastPong.set(ws,performance.now());metrics.admitted++;
   ws.on('error',()=>{});ws.on('close',()=>{if(peers.get(seat)===ws){peers.delete(seat);deliveryReady.delete(seat);}});
   ws.on('pong',()=>{if(ws===labSilentSocket)return;lastPong.set(ws,performance.now());metrics.pongs++;room.heartbeat(claim).catch(e=>{fatal=e;});});
   let iceEpoch=0,iceCount=0;
   ws.on('message',async raw=>{
    let j;
    try{
     if(session.expiry<=performance.now())return ws.close(1008,'QA ended');
     j=JSON.parse(raw);
     if(wssOnly&&['path','signal','ice'].includes(j.op))throw Error('QA_WSS_ONLY');
     let value;
     if(j.op==='probe'){
      if(seat===frozenHost)return;
      if(challenge?.ws!==ws||challenge.epoch!==epoch||challenge.until<performance.now()||challenge.nonce!==j.nonce)return;
      challenge=null;await room.hostProgress(claim,epoch);lastAck=performance.now();metrics.probeAck++;return;
     }else if(j.op==='path'&&operator){
      if(j.epoch!==epoch||seat===host||j.pair!==pairGeneration(generations,seat,host)||j.pair===null)throw Error('RTC_PAIR_STALE');
      if(frozenHost!==host&&j.open===true)deliveryReady.set(seat,epoch);
      else deliveryReady.delete(seat);
      value=true;
     }else if(j.op==='signal'){
      const snapshot=await room.snapshot();
      const message=routeDescription(j.description,seat,{host:snapshot.host,epoch:snapshot.epoch,seats:[...peers.keys()]});
      const pair=pairGeneration(generations,seat,message.to);
      if(operator&&(!pair||j.pair!==pair))throw Error('RTC_PAIR_STALE');
      const recipient=peers.get(message.to);
      if(recipient?.readyState!==1)throw Error('SIGNAL_PEER_OFFLINE');
      emit(recipient,{type:'signal',message:{...message,pair}});metrics.signals++;
      value=true;
     }else if(j.op==='ice'){
      const state=await room.snapshot();
      const message=routeCandidate(j.message,seat,{host:state.host,epoch:state.epoch,seats:[...peers.keys()]});
      if(iceEpoch!==state.epoch){iceEpoch=state.epoch;iceCount=0;}
      if(++iceCount>100)throw Error('ICE_BOUNDED');
      const pair=pairGeneration(generations,seat,message.to);
      if(operator&&(!pair||j.pair!==pair))throw Error('RTC_PAIR_STALE');
      const other=peers.get(message.to);if(other?.readyState!==1)throw Error('SIGNAL_PEER_OFFLINE');
      emit(other,{type:'ice',message:{...message,pair}});metrics.iceSignals++;value=true;
     }else if(j.op==='play'&&operator){
      if(start===null)throw Error('WAITING_FOR_FOUR');
      value=await flow(async()=>{
       const {packet,state}=await room.roll(claim,{epoch:j.epoch,rev:j.rev},{wssRouteEpoch:true,includeState:true});
       metrics.rolls++;
       if(labSuppressPong&&metrics.rolls===1)labSilentSocket=peers.get(3);
       if(labOfflineSeatMs&&metrics.rolls===1){
        labSeatOfflineUntil=performance.now()+labOfflineSeatMs;
        peers.get(3)?.terminate();
       }
       if(labDisconnectAfterFirst&&metrics.rolls===1)peers.get(seat)?.terminate();
       if(labAutoHostLoss&&metrics.rolls===2)frozenHost=state.host;
       publish(packet,state);return {epoch:state.epoch,rev:state.rev};
      });
     }else if(j.op==='roll'&&!operator){
      const b=await room.roll(claim,{epoch:j.epoch,rev:j.rev});metrics.rolls++;
      value=Buffer.from(b).toString('base64url');
     }else if(j.op==='repair'){
      const {packets}=await room.repair(claim,{epoch:j.epoch,rev:j.rev});
      if(packets?.length!==1)throw Error('REPAIR_RANGE');
      metrics.repairs++;value=Buffer.from(packets[0]).toString('base64url');
     }else if(j.op==='state'){
      const {snapshot}=await room.repair(claim,{epoch:0,rev:0});
      if(j.epoch+1===snapshot.epoch&&j.rev===snapshot.rev&&j.tag===digest(snapshot).toString('hex')){
       const {room,epoch,rev,host}=snapshot;metrics.compact++;value={room,epoch,rev,host};
      }else{metrics.full++;value=snapshot;}
     }else throw Error('QA_OP');
     emit(ws,{id:j.id,value});
    }catch(e){emit(ws,{id:j?.id,error:e.message});}
   });
   const initialState=await room.snapshot();
   if(peers.get(seat)!==ws)return;
   emit(ws,{type:'ready',seat,ctx:room.ctx,key:room.publicKey,active:start!==null,p2pEnabled:!wssOnly,stun:wssOnly?null:(scope?.stun??(labExternalStun?'stun:stun.cloudflare.com:3478':null)),state:initialState,generations:[...generations]});
   if(operator&&generation>1){
    for(const p of peers.values())if(p!==ws)emit(p,{type:'peer-generation',seat,generation});
   }
   if(operator&&start===null&&peers.size===4){
    const initial=await room.armQa();
    if(start===null&&peers.size===4){start=performance.now();for(const p of peers.values())emit(p,{type:'armed',state:initial,generations:[...generations]});}
   }
  });
 });
 const pulse=setInterval(async()=>{
  if(start===null||busy)return;busy=true;
  try{
   const pulseAt=performance.now();
   for(const p of peers.values())if(p.readyState===1){
    if(pulseAt-lastPong.get(p)>=6000){metrics.staleSockets++;p.terminate();continue;}
    if(pulseAt-(lastPing.get(p)??-Infinity)>=150){lastPing.set(p,pulseAt);if(reserve(256))p.ping();}
   }
   await flow(async()=>{
   const t=await room.tick();
   if(t.type==='migrated'){
    epoch=t.state.epoch;host=t.state.host;metrics.migrations++;challenge=null;deliveryReady.clear();lastAck=0;
    for(const p of peers.values())emit(p,{type:'migration',epoch,host,rev:t.state.rev});
   }
   if(t.type==='wss-only')forceWss=true;
   if(t.type==='active'||t.type==='migrated')forceWss=false;
   if(operator&&['skip','settled'].includes(t.type))publish(t.packet,t.state);
   });
   const now=performance.now(),p=peers.get(host);
   if(p?.readyState===1&&(!challenge||challenge.until<=now)&&now-lastAck>=(scope?1050:280)){
    const nonce=token();challenge={ws:p,epoch,nonce,until:now+(scope?2500:200)};emit(p,{type:'probe',nonce});
   }
  }catch(e){fatal=e;}finally{busy=false;}
 },30);
 const cutoff=setTimeout(()=>{stopped=true;for(const p of peers.values())p.terminate();},lifespan);
 server.listen(scope?.port??0,scope?'0.0.0.0':'127.0.0.1');await once(server,'listening');if(!scope)origin='https://127.0.0.1:'+server.address().port;
 return {origin,cert,invitations:scope?[]:[...invitations.keys()],
  start(){if(peers.size!==4)throw Error('FOUR_SEATS');start=performance.now();},
  async inspect(){if(fatal)throw fatal;return {metrics:{...metrics},state:await room.snapshot(),sockets:peers.size,allowance:allowance?.read()??null};},
  async close(){clearTimeout(cutoff);clearInterval(pulse);for(const p of peers.values())p.terminate();await new Promise(r=>{server.close(r);server.closeAllConnections();});}
 };
}
