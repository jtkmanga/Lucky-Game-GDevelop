import {randomBytes, randomInt} from 'node:crypto';
import {encode} from '../packed-receipt.mjs';
import {apply, entropy, requireThat, TURN_MS} from '../protocol.mjs';

const deny=(ok,label)=>requireThat(ok,label);
export const makeSerial=()=>{let tail=Promise.resolve();return job=>{const done=tail.then(job);tail=done.catch(()=>{});return done;};};
// Isolated room prototype. Bind identity and VIP entitlement through a trusted
// callback; neither host nor client packets can write an account or points.
export async function createRoom({rules,room,mode='free',members,checkVip=async()=>false,
  leaseMs=250, progressLeaseMs=0, allowWssQuorum=false, mono=()=>performance.now(), now=()=>Date.now(),seed=13,
  saveResult=async()=>{throw Error('PERSISTENCE_REQUIRED');}, rng=randomInt}){
  deny(/^[a-zA-Z0-9-]{8,72}$/.test(room),'ROOM');
  deny(Number.isFinite(progressLeaseMs)&&progressLeaseMs>=0,'PROGRESS_SETTINGS');
  const size=mode==='free'?4:mode==='vip'?2:0;
  deny(members.length===size&&new Set(members).size===size&&size>0,'ROOM_MEMBERS');
  if(mode==='vip')for(const id of members)deny(await checkVip(id),'VIP_REQUIRED');
  const origin=now(),ctx=Object.freeze({room,origin});
  const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
  const receipts=[],serial=makeSerial(), sessions=new Map(),seatsByUid=new Map(members.map((u,s)=>[u,s]));
  const min=size===4?3:1;
  let state={room,epoch:1,rev:0,host:0,deadline:origin+TURN_MS,
    game:rules.create(members.map((_u,i)=>'QA '+(i+1)),mode,entropy(seed))};
  let deadlineForProgress=mono()+progressLeaseMs;
  const copied=()=>structuredClone(state);
  const session=({uid,gen})=>{
    const seat=seatsByUid.get(uid),claim=sessions.get(seat);
    deny(claim?.gen===gen&&typeof gen==='string','SESSION');
    return {seat,claim};
  };
  const live=()=>[...sessions].filter(([_s,c])=>mono()-c.heard<leaseMs).map(([s])=>s).sort((a,b)=>a-b);
  const canPlay=()=>{const l=live();return l.length>=min&&(allowWssQuorum||l.includes(state.host));};
  const publicKey=await crypto.subtle.exportKey('jwk',keys.publicKey);
  const metrics={moves:0,skips:0,migrations:0,rejoins:0,stalls:0,writeAttempts:0};
  let terminalPending=null;
  function publish(kind,next,packet){
    state=next;receipts.push({epoch:state.epoch,rev:state.rev,packet});
    if(receipts.length>32)receipts.shift();
    if(kind==='roll')metrics.moves++;else metrics.skips++;
    return packet;
  }
  async function flushTerminal(){
    const p=terminalPending;
    metrics.writeAttempts++;
    // If commit acknowledgement was lost, retry this exact signed receipt,
    // not a newly rolled dice outcome. State and rewards become visible only
    // after authoritative persistence acknowledges.
    await saveResult(structuredClone(p.record));
    terminalPending=null;
    return publish(p.kind,p.next,p.packet);
  }
  async function commit(kind){
    const event={room,epoch:state.epoch,rev:state.rev+1,actor:state.game.current,
      kind,deadline:now()+TURN_MS,...(kind==='roll'?{dice:1+rng(6),salt:rng(2**32)}:{})};
    const next=apply(rules,state,event);
    const packet=await encode(ctx,event,keys.privateKey);
    if(next.game.over){
      terminalPending={kind,next,packet,record:{room,rev:next.rev,mode,winner:members[next.game.winner],
        awards:next.game.players.map(p=>({uid:members[p.id],points:p.score})),
        terminal:{epoch:next.epoch, rev:next.rev, map:next.game.map, winnerSeat:next.game.winner,
          positions:next.game.players.map(p=>p.pos), scores:next.game.players.map(p=>p.score)},
        ctx,publicKey,receipt:Buffer.from(packet).toString('base64url')}};
      return flushTerminal();
    }
    return publish(kind,next,packet);
  }
  return {ctx,metrics,publicKey,
    armQa(){return serial(()=>{deny(state.rev===0,'QA_ALREADY_PLAYING');state={...state,deadline:now()+TURN_MS};return copied();});},
    join(uid){return serial(()=>{
      const seat=seatsByUid.get(uid);deny(seat!==undefined,'MEMBERSHIP');
      if(sessions.has(seat))metrics.rejoins++;
      const gen=randomBytes(16).toString('hex');sessions.set(seat,{gen,heard:mono()});
      return {uid,seat,gen,state:copied()};
    });},
    heartbeat(claim){return serial(()=>{session(claim).claim.heard=mono();return {e:state.epoch,h:state.host,r:state.rev};});},
    hostProgress(claim,epoch){return serial(()=>{
      const {seat}=session(claim);
      deny(progressLeaseMs>0&&seat===state.host&&epoch===state.epoch,'HOST_EPOCH');
      deadlineForProgress=mono()+progressLeaseMs;
    });},
    repair(claim,{epoch,rev}){return serial(()=>{
      session(claim);
      if(epoch===state.epoch&&Number.isInteger(rev)&&rev>=0&&rev<=state.rev){
        const newer=receipts.filter(x=>x.epoch===epoch&&x.rev>rev);
        if(newer.length===state.rev-rev)return {packets:newer.map(x=>x.packet.slice())};
      }
      return {snapshot:copied()}; // trusted TLS control plane only
    });},
    roll(claim,{epoch,rev},{wssRouteEpoch=false,includeState=false}={}){return serial(async()=>{
      const {seat}=session(claim);
      deny(canPlay(),'LEASE');
      const routeFence=epoch===state.epoch||(wssRouteEpoch&&allowWssQuorum&&Number.isSafeInteger(epoch)&&epoch>0&&epoch<state.epoch);
      deny(routeFence&&rev===state.rev,'FENCE');
      deny(!state.game.over&&seat===state.game.current&&live().includes(seat),'ACTOR');
      if(!terminalPending)deny(now()<state.deadline,'CLOCK');
      const packet=await (terminalPending?flushTerminal():commit('roll'));
      return includeState?{packet,state:copied()}:packet;
    });},
    tick(){return serial(async()=>{
      if(state.game.over)return {type:'finished'};
      if(terminalPending)return {type:'settled',packet:await flushTerminal(),state:copied()};
      const peers=live();
      if(!peers.includes(state.host)||(progressLeaseMs&&mono()>=deadlineForProgress)){
        const candidates=peers.filter(seat=>seat!==state.host);
        if(candidates.length<min){
          if(!allowWssQuorum||peers.length<min){metrics.stalls++;return {type:'paused'};}
          if(now()>=state.deadline)return {type:'skip',packet:await commit('skip'),state:copied()};
          return {type:'wss-only'};
        }
        state={...state,epoch:state.epoch+1,host:candidates[0]};
        deadlineForProgress=mono()+progressLeaseMs;
        metrics.migrations++;return {type:'migrated',state:copied()};
      }
      if(peers.length<min){metrics.stalls++;return {type:'paused'};}
      if(now()>=state.deadline)return {type:'skip',packet:await commit('skip'),state:copied()};
      return {type:'active'};
    });},
    snapshot:()=>serial(copied)
  };
}
