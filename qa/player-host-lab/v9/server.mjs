// Local QA child: one TLS listener, independent of the player process.
import https from 'node:https';
import {createRequire} from 'node:module';
import {randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {monitorEventLoopDelay} from 'node:perf_hooks';
import {createRoom} from '../v2/host-authority.mjs';
import {staggered} from '../v5/heartbeat.mjs';
import {digest} from './common.mjs';
const require=createRequire(import.meta.url),rules=require(process.env.LUCKY_RULES_PATH);
const {WebSocketServer}=require(process.env.LUCKY_WS_PATH??'ws');
const tls={key:await readFile(process.env.LUCKY_LAB_TLS_KEY),cert:await readFile(process.env.LUCKY_LAB_TLS_CERT)};
const server=https.createServer(tls,(_req,res)=>res.writeHead(404).end());
const count=process.argv.includes('--one-room')?1:250, lease=760, divisions=8;
const sparse=process.argv.includes('--sparse');
const hub=new WebSocketServer({noServer:true,perMessageDeflate:false,maxPayload:25});
const tickets=new Map(), rooms=[], groups=Array.from({length:divisions},()=>[]);
const lag=monitorEventLoopDelay({resolution:10});
const counters={appChallenges:0,appAcks:0,appDownBytes:0,repairDownBytes:0,compactReplies:0,snapshots:0,rolls:0,migrations:0,progressRejected:0};
let fatal, measurement, timer;
const pulse=staggered({groups:6,stepMs:25,refresh:({r,claim})=>r.auth.heartbeat(claim),onError:e=>{fatal=e;}});
server.on('upgrade',(req,socket,head)=>{
 const item=tickets.get(req.headers.authorization??'');
 if(req.url!=='/loopback-qa'||!item)return socket.destroy();
 tickets.delete(req.headers.authorization);
 hub.handleUpgrade(req,socket,head,ws=>{
  const {r,seat,claim}=item;r.peers.set(seat,ws);
  ws.on('error',()=>{});ws.on('close',()=>r.peers.delete(seat));pulse.bind(ws,item);
  ws.on('message',async (b,bin)=>{
   if(!bin)return ws.close(1008,'QA');
   try{
    if(b.length===9&&b[0]===81){
     const challenge=r.challenge;
     if(challenge?.ws!==ws||challenge.expiry<=performance.now()||!b.equals(challenge.body))return;
     r.challenge=null;
     try{await r.auth.hostProgress(claim,challenge.epoch);counters.appAcks++;r.lastAck=performance.now();}
     catch(e){if(e.message!=='HOST_EPOCH')throw e;counters.progressRejected++;}
    }else if(b.length===25&&b[0]===82){
     const {snapshot}=await r.auth.repair(claim,{rev:0,epoch:0});
     const {room,epoch,rev,host}=snapshot;
     const small=b.readUInt32BE(1)+1===epoch&&b.readUInt32BE(5)===rev&&digest(snapshot).equals(b.subarray(9));
     const data=JSON.stringify(small?{room,epoch,rev,host}:snapshot);
     counters[small?'compactReplies':'snapshots']++;counters.repairDownBytes+=Buffer.byteLength(data);ws.send(data);
    }else if(b.length===9&&b[0]===83){
     const packet=await r.auth.roll(claim,{epoch:b.readUInt32BE(1),rev:b.readUInt32BE(5)});
     counters.rolls++;ws.send(packet,{binary:true});
    }else if(b.length===9&&b[0]===84){
     const {packets}=await r.auth.repair(claim,{epoch:b.readUInt32BE(1),rev:b.readUInt32BE(5)});
     if(packets?.length!==1)throw Error('REPAIR_RANGE');
     ws.send(packets[0],{binary:true});
    }else ws.close(1008,'QA');
   }catch(e){fatal=e;ws.send(JSON.stringify({error:e.message}));}
  });
 });
});
function beginTick(){
 let index=0,busy=false;
 return setInterval(async()=>{
  if(busy)return;busy=true;
  const g=groups[index];index=(index+1)%divisions;
  try{
    await Promise.all(g.map(async r=>{
     const x=await r.auth.tick();
     if(x.type==='migrated'){
      r.host=x.state.host;r.epoch=x.state.epoch;r.challenge=null;r.lastAck=null;counters.migrations++;
      process.send({kind:'migration',room:r.n,epoch:r.epoch,host:r.host,rev:x.state.rev});
     }
     const now=performance.now();
     if(r.challenge?.expiry>now)return;
     if(sparse&&r.lastAck!=null&&now-r.lastAck<310)return;
     const ws=r.peers.get(r.host);
     if(ws?.readyState!==1)return;
     const body=Buffer.concat([Buffer.from([81]),randomBytes(8)]);
     r.challenge={ws,body,epoch:r.epoch,expiry:now+190};
     counters.appChallenges++;counters.appDownBytes+=body.length;ws.send(body,{binary:true});
    }));
  }catch(e){fatal=e;}finally{busy=false;}
 },18);
}
process.on('message',async (m)=>{
 try{
  let value;
  if(m.action==='prepare'){
   if(rooms.length)throw Error('ALREADY_PREPARED');
   value=await Promise.all(Array.from({length:count},async(_,n)=>{
    const members=Array.from({length:4},(__,s)=>'fixture-'+n+'-'+s);
    const auth=await createRoom({rules,room:'split-room-'+n,members,leaseMs:lease,progressLeaseMs:lease,mono:()=>measurement?.running?performance.now()-measurement.t:0,rng:m=>m===6?2:17});
    const r=rooms[n]={auth,n,peers:new Map(),host:0,epoch:1};
    groups[n%divisions].push(r);
    const claims=await Promise.all(members.map(s=>auth.join(s)));
    return {ctx:auth.ctx,key:auth.publicKey,state:claims[0].state,users:claims.map((claim,seat)=>{
      const token=randomBytes(24).toString('hex');tickets.set(token,{r,claim,seat});return token;
    })};
   }));
  }else if(m.action==='start'){
   if(hub.clients.size!==4*count||tickets.size)throw Error('SOCKET_SCOPE');
   global.gc?.();lag.enable();
   measurement={running:true,t:performance.now(),cpu:process.cpuUsage(),rssMB:process.memoryUsage().rss/1e6,initial:{...counters},p:pulse.counts()};
   timer=beginTick();value=true;
  }else if(m.action==='sample'){
   if(fatal)throw fatal;
   const t=performance.now(), c=process.cpuUsage(measurement.cpu), rss=process.memoryUsage().rss/1e6;
   value={windowMs:t-measurement.t,cpuMs:(c.user+c.system)/1000,rssStartMB:measurement.rssMB,rssMB:rss,eventLoopP99Ms:lag.percentile(99)/1e6,
    metrics:{...counters},transport:pulse.counts(),sockets:hub.clients.size};
  }else if(m.action==='stop') {
   clearInterval(timer);pulse.stop();lag.disable();
   for(const ws of hub.clients)ws.terminate();
   server.close(()=>process.exit(0));
   return;
  }else throw Error('QA_ACTION');
  process.send({kind:'reply',id:m.id,value});
 }catch(e){process.send({kind:'reply',id:m.id,error:e.message});}
});
process.on('disconnect',()=>process.exit(0));
server.listen(0,'127.0.0.1',()=>process.send({kind:'ready',port:server.address().port}));
