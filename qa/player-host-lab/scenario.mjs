import {apply, byteLength, checkSnapshot, nextSeat, requireThat, starting, TURN_MS} from './protocol.mjs';
const ENC=new TextEncoder();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const cryptoRandom=max=>Math.floor(crypto.getRandomValues(new Uint32Array(1))[0]/2**32*max);
const alg={name:'ECDSA',hash:'SHA-256'};
const sigBytes=s=>Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
const cloneJson=x=>JSON.parse(JSON.stringify(x));
export async function scenario({rules,makePair,authority,steps=30,now=()=>Date.now(),skipWait, failureRev=7}){
  const hybrid=Boolean(authority);
  let canonical=starting(rules,now(),13);
  const verifyKey=hybrid?await crypto.subtle.importKey('jwk',authority.publicKey,{name:'ECDSA',namedCurve:'P-256'},false,['verify']):null;
  async function verified(envelope,kind){
    const {sig,...body}=envelope;
    requireThat(body.kind===kind&&await crypto.subtle.verify(alg,verifyKey,sigBytes(sig),ENC.encode(JSON.stringify(body))),'SIGNATURE');
    return body.data;
  }
  if(hybrid)canonical=await verified(await authority.snapshot(),'snapshot');
  const views=Array.from({length:4},()=>cloneJson(canonical));
  let live=[0,1,2,3],pairs=new Map(),relayBytes=0,signalingBytes=0,intentBytes=0,p2pMessages=0,forcedSkip=0;
  const receiptMs=[],migration=[],ice=[],iceFinal=[],authorityMs=[];
  let inFlight,firstError;
  function send(channel,payload){
    requireThat(channel.readyState==='open'&&channel.bufferedAmount<65536,'CHANNEL_BACKPRESSURE');
    const size=byteLength(payload);requireThat(size<=16384,'FRAME_LIMIT');
    channel.send(JSON.stringify(payload));p2pMessages++;relayBytes+=size;
  }
  async function wait(check,label){
    const deadline=performance.now()+4200;
    while(!check()){
      if(firstError)throw firstError;
      requireThat(performance.now()<deadline,label);await sleep(1);
    }
  }
  async function build(){
    const begin=performance.now(),host=canonical.host;
    await Promise.all(live.filter(s=>s!==host).map(async seat=>{
      const p=await makePair(async msg=>{signalingBytes+=byteLength(msg);return msg;});
      pairs.set(seat,p);
      p.host.addEventListener('message',e=>{
        try{
          const m=JSON.parse(e.data);
          if(m.kind==='intent'&&inFlight?.actor===seat&&m.epoch===canonical.epoch&&m.rev===canonical.rev)inFlight.intent=true;
          else if(m.kind==='ack'&&m.epoch===canonical.epoch&&m.rev===canonical.rev)inFlight?.acks.add(seat);
          else throw Error('UNEXPECTED_HOST_FRAME');
        }catch(err){firstError=err;}
      });
      p.peer.addEventListener('message',async e=>{
        try{
          const m=JSON.parse(e.data);
          const event=hybrid?await verified(m,'event'):m;
          const next=apply(rules,views[seat],event);
          views[seat]=next;
          send(p.peer,{kind:'ack',epoch:next.epoch,rev:next.rev});
        }catch(err){firstError=err;}
      });
    }));
    return performance.now()-begin;
  }
  function close(){for(const p of pairs.values())p.close();pairs.clear();}
  const setupMs=await build();
  try{
    ice.push(...await Promise.all([...pairs.values()].map(x=>x.stats())));
    let moved=false,rollbackRev=null,retainedAccepted=false;
    for(let i=0;i<steps&&!canonical.game.over;i++){
      const begin=performance.now(),before=canonical,actor=before.game.current,host=before.host;
      const skip=!live.includes(actor)||(i===2&&skipWait);
      const req={room:before.room,epoch:before.epoch,rev:before.rev};
      inFlight={actor,intent:actor===host||skip,acks:new Set()};
      if(!skip&&actor!==host){
        const m={kind:'intent',epoch:req.epoch,rev:req.rev};
        send(pairs.get(actor).peer,m);intentBytes+=byteLength(m);
        await wait(()=>inFlight.intent,'INTENT_TIMEOUT');
      }
      if(skip){
        if(!skipWait)break;
        await skipWait(before.deadline);
        forcedSkip++;
      }
      const authBegin=performance.now();
      let frame,event;
      if(hybrid){
        frame=await authority.submit(skip?host:actor,req,skip);
        event=await verified(frame,'event');authorityMs.push(performance.now()-authBegin);
      }else{
        event={room:before.room,epoch:req.epoch,rev:req.rev+1,actor,kind:skip?'skip':'roll',
          ...(skip?{}:{dice:1+cryptoRandom(6),salt:cryptoRandom(2**32)}),deadline:now()+TURN_MS};
        frame=event;
      }
      if(i===failureRev&&!moved){
        // Drop after computation / authoritative acceptance, BEFORE host broadcast.
        // Simulates abrupt transport loss but not mobile process scheduling or detection.
        const migrateStart=performance.now();
        iceFinal.push(...await Promise.all([...pairs.values()].map(x=>x.stats())));
        live=live.filter(s=>s!==host);close();
        const next=hybrid?await verified(await authority.migrate(live),'snapshot'):
          {...before,epoch:before.epoch+1,host:nextSeat(live)};
        checkSnapshot(before,next);
        retainedAccepted=next.rev===event.rev;rollbackRev=next.rev;
        requireThat(hybrid?retainedAccepted:next.rev===before.rev,'MIGRATION_REVISION');
        canonical=next;for(const s of live)views[s]=cloneJson(next);
        await build();
        migration.push(performance.now()-migrateStart);
        ice.push(...await Promise.all([...pairs.values()].map(x=>x.stats())));
        if(hybrid){
          let denied=false;
          try{await authority.submit(actor,req,false);}catch(e){denied=String(e.message).includes('FENCE');}
          requireThat(denied,'STALE_EPOCH_NOT_FENCED');
        }else{
          let denied=false;
          try{apply(rules,canonical,event);}catch(e){denied=String(e.message).includes('SEQUENCE');}
          requireThat(denied,'STALE_EPOCH_NOT_FENCED');
        }
        moved=true;continue;
      }
      const next=apply(rules,before,event);canonical=next;views[host]=cloneJson(next);
      for(const p of pairs.values())send(p.host,frame);
      await wait(()=>inFlight.acks.size===pairs.size,'FANOUT_TIMEOUT');
      for(const s of live)requireThat(JSON.stringify(views[s])===JSON.stringify(next),'DIVERGENCE');
      if(!skip)receiptMs.push(performance.now()-begin);
    }
    requireThat(moved,'NOT_MIGRATED');
    iceFinal.push(...await Promise.all([...pairs.values()].map(x=>x.stats())));
    const pct=(xs,p)=>xs.length?+xs.toSorted((a,b)=>a-b)[Math.ceil(xs.length*p)-1].toFixed(2):null;
    return {fabric:ice[0]?.local==='MEMORY'?'memory':'rtc',mode:hybrid?'hybrid':'pure_unranked',
      setupMs:+setupMs.toFixed(2),signalingBytes,p2pBytes:relayBytes,intentBytes,p2pMessages,
      finalRevision:canonical.rev,nonSkipFanouts:receiptMs.length,skips:forcedSkip,
      intentToAllAckP95Ms:pct(receiptMs,.95),submitAndVerifyP95Ms:pct(authorityMs,.95),
      migrationMs:+migration[0].toFixed(2),retainedAccepted,rollbackRev,survivors:live.length,
      ended:canonical.game.over,ice,iceFinal};
  }finally{close();}
}
