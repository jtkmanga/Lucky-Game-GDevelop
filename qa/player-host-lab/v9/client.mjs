import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {batch,compact,digest} from './common.mjs';
import {decode} from '../packed-receipt.mjs';
import {apply} from '../protocol.mjs';
const require=createRequire(import.meta.url),rules=require(process.env.LUCKY_RULES_PATH);
const {WebSocket}=require(process.env.LUCKY_WS_PATH??'ws');
const mode=process.argv[2];assert.ok(['burst','waves','burst-sparse','steady','steady-sparse'].includes(mode));
const cert=await readFile(process.env.LUCKY_LAB_TLS_CERT);
const child=fork(new URL('./server.mjs',import.meta.url),mode.endsWith('-sparse')?['--sparse']:[],{execArgv:['--expose-gc']});
const control=new Map(), arrivals=new Map(), wsAll=[];
let seq=0;
child.on('message',m=>{
 if(m.kind==='reply'){const f=control.get(m.id);if(f){control.delete(m.id);m.error?f.reject(Error(m.error)):f.resolve(m.value);}}
 if(m.kind==='migration'){
   if(arrivals.has(m.room)){process.exitCode=1;return;}
   arrivals.set(m.room,{...m,t:performance.now()});
 }
});
const ask=action=>new Promise((resolve,reject)=>{
 const id=++seq;control.set(id,{resolve,reject});child.send({action,id});
});
const header=(op,v)=>{const b=Buffer.alloc(9);b[0]=op;b.writeUInt32BE(v.epoch,1);b.writeUInt32BE(v.rev,5);return b;};
function request(ws,b){
 return new Promise((resolve,reject)=>{
  const finish=(e,v)=>{clearTimeout(t);ws.off('message',msg);ws.off('close',close);e?reject(e):resolve(v);};
  const close=()=>finish(Error('SOCKET_CLOSED'));
  const msg=(b,bin)=>{
   if(bin&&b.length===9&&b[0]===81)return;
   try{const v=bin?b:JSON.parse(b);finish(v.error?Error(v.error):null,v);}
   catch(e){finish(e);}
  };
  const t=setTimeout(()=>finish(Error('LOCAL_TIMEOUT')),4000);
  ws.once('close',close);ws.on('message',msg);ws.send(b,{binary:true});
 });
}
async function wait(fn){
 const by=performance.now()+4800;
 do{const x=await fn();if(x)return x;await sleep(10);}while(performance.now()<by);
 throw Error('WAIT_TIMEOUT');
}
const ms=x=>+x.toFixed(2);
function pct(a,q){const sorted=a.toSorted((x,y)=>x-y);return ms(sorted[Math.ceil(sorted.length*q)-1]);}
try{
 const [{port,kind}]=await once(child,'message');assert.equal(kind,'ready');
 const rs=await ask('prepare');assert.equal(rs.length,250);
 const rooms=[];
 const seats=[0,1,2,3];
 await batch(rs,20,async (r,n)=>{
  const room=rooms[n]={...r,n,clients:[],initial:r.state,handler:true};
  room.public=await crypto.subtle.importKey('jwk',r.key,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  await Promise.all(seats.map(async s=>{
   const ws=new WebSocket('wss://127.0.0.1:'+port+'/loopback-qa',{ca:cert,headers:{authorization:r.users[s]},handshakeTimeout:5500,perMessageDeflate:false});
   wsAll.push(ws);room.clients[s]=ws;ws.on('error',()=>{});
   ws.on('message',(b,bin)=>{
    if(bin&&b.length===9&&b[0]===81&&!(s===0&&!room.handler))ws.send(b,{binary:true});
   });
   await once(ws,'open');
  }));
 });
 await ask('start');
 await wait(async()=> (await ask('sample')).metrics.appAcks>=500);
 await batch(rooms,32,async r=>{
   const packet=await request(r.clients[0],header(83,r.initial));
   r.curr=apply(rules,r.initial,await decode(r.ctx,packet,r.public));assert.equal(r.curr.rev,1);assert.equal(r.curr.game.current,1);
 });
 assert.equal(arrivals.size,0);
 const start=await ask('sample');
 if(mode.startsWith('steady')){
  await sleep(3000);
  const end=await ask('sample'), span=end.windowMs-start.windowMs;
  assert.equal(end.metrics.migrations,0);assert.equal(end.sockets,1000);
  assert.equal(end.metrics.progressRejected,0);assert.ok(arrivals.size===0);
  const sent=end.metrics.appChallenges-start.metrics.appChallenges;
  console.log(JSON.stringify({mode,rooms:250,sockets:end.sockets,windowMs:ms(span),appChallenges:sent,
    appChallengeHz:ms(sent*1000/span),appDownBytes:end.metrics.appDownBytes-start.metrics.appDownBytes,
    appAcked:end.metrics.appAcks-start.metrics.appAcks,serverCpuMs:ms(end.cpuMs-start.cpuMs),
    serverRSSMB:ms(end.rssMB),migrations:0}));
 }else {
 const wave=mode==='waves'?40:200;
 const jobs=rooms.slice(0,200), timing=[], handled=[];
 for(let i=0;i<jobs.length;i+=wave){
  const group=jobs.slice(i,i+wave);
  for(const r of group){r.handler=false;r.faultAt=performance.now();}
  for(const r of group){
   handled.push((async()=>{
    // Proof that WSS receipt repair need not wait for a host transition.
    let repairLead=false;
    if(r.n%wave===0){
      const repair=await request(r.clients[2],header(84,r.initial));
      assert.deepEqual(apply(rules,r.initial,await decode(r.ctx,repair,r.public)),r.curr);
      assert.equal(arrivals.has(r.n),false);repairLead=true;
    }
    const m=await wait(()=>arrivals.get(r.n));
    assert.equal(m.host,1);assert.equal(m.epoch,2);assert.equal(m.rev,1);
    const verify=async (s,v)=>{
      const b=Buffer.concat([header(82,v),digest(v)]);
      return compact(v,await request(r.clients[s],b));
    };
    const [one,two,three]=await Promise.all([verify(1,r.curr),verify(2,r.curr),verify(3,r.n%10===0?r.initial:r.curr)]);
    assert.deepEqual(one,two);assert.deepEqual(one,three);assert.equal(one.rev,1);
    const packet=await request(r.clients[1],header(83,one));
    const after=apply(rules,one,await decode(r.ctx,packet,r.public));assert.equal(after.epoch,2);assert.equal(after.rev,2);
    // Share the same authoritative fallback receipt by fetching it over WSS on both other seats.
    for(const s of [2,3]){
     const own=await request(r.clients[s],header(84,one));assert.ok(own.equals(packet));
    }
    timing.push({hostMs:m.t-r.faultAt, playableMs:performance.now()-r.faultAt});
    r.handler=true;
    const returned=await verify(0,r.curr);assert.deepEqual(returned,after);
    return repairLead;
   })().then(value=>({value}), error=>({error})));
  }
  if(mode==='waves')await sleep(190);
 }
 const results=await Promise.all(handled);
 const bad=results.find(x=>x.error);if(bad)throw bad.error;
 assert.equal(timing.length,200);assert.equal(arrivals.size,200);assert.ok(!rooms.slice(200).some(r=>arrivals.has(r.n)));
 await batch(rooms.slice(200),20,async r=>{
   const b=await request(r.clients[1],header(83,r.curr)), after=apply(rules,r.curr,await decode(r.ctx,b,r.public));
   assert.equal(after.host,0);assert.equal(after.rev,2);assert.equal(after.epoch,1);
 });
 const end=await ask('sample');
 assert.equal(end.sockets,1000);assert.equal(end.metrics.migrations-start.metrics.migrations,200);
 const deltas=(a,b)=>Object.fromEntries(Object.keys(a).map(k=>[k,a[k]-b[k]]));
 const m=deltas(end.metrics,start.metrics);
 assert.equal(m.compactReplies,580);assert.equal(m.snapshots,220);
 assert.equal(m.rolls,250);assert.ok(m.appAcks>0);
 const cpuMs=end.cpuMs-start.cpuMs, windowMs=end.windowMs-start.windowMs;
 console.log(JSON.stringify({mode,rooms:250,sockets:end.sockets,failedHostApps:200,healthy:50,
  movedAndPlayable:timing.length,repairedBeforeSwap:results.filter(x=>x.value).length,
  hostSwitchP95Ms:pct(timing.map(x=>x.hostMs),.95),firstPlayableP95Ms:pct(timing.map(x=>x.playableMs),.95),firstPlayableP99Ms:pct(timing.map(x=>x.playableMs),.99),
  server:{windowMs:ms(windowMs),cpuMs:ms(cpuMs),avgCores:+(cpuMs/windowMs).toFixed(3),rssStartMB:ms(start.rssMB),rssEndMB:ms(end.rssMB),eventLoopP99Ms:ms(end.eventLoopP99Ms),metrics:m,transport:deltas(end.transport,start.transport)}}));
}
}finally{
 for(const ws of wsAll)ws.terminate();
 child.send({action:'stop'},()=>{});
 const kill=setTimeout(()=>child.kill('SIGTERM'),1500); if(child.exitCode===null)await once(child,'exit');clearTimeout(kill);
}
