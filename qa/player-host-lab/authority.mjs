import {randomBytes,randomInt} from 'node:crypto';
import {apply, checkSnapshot, nextSeat, parseIntent, requireThat, starting, TURN_MS} from './protocol.mjs';

const ENC=new TextEncoder();
const ALG={name:'ECDSA',hash:'SHA-256'};
export async function createAuthority(rules,{now=()=>Date.now(),random=max=>randomInt(max),seed=randomInt(2**32)}={}){
  const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
  const publicKey=await crypto.subtle.exportKey('jwk',keys.publicKey);
  const tokens=Array.from({length:4},()=>randomBytes(24).toString('base64url'));
  let state=starting(rules,now(),seed),tail=Promise.resolve();
  const ledger=new Map();
  const audit={committedEvents:0,settlements:0,clientSuppliedScores:0,dbCalls:0};
  async function sign(kind,data){
    const signed={kind,data};
    return {...signed,sig:Buffer.from(await crypto.subtle.sign(ALG,keys.privateKey,ENC.encode(JSON.stringify(signed)))).toString('base64url')};
  }
  function serial(task){
    const out=tail.then(task);
    tail=out.catch(()=>{});
    return out;
  }
  function submit(token,intent,skip=false){
    const actor=tokens.indexOf(token);
    requireThat(actor!==-1,'AUTH');
    const msg=parseIntent(intent);
    return serial(async()=>{
      requireThat(msg.room===state.room&&msg.epoch===state.epoch&&msg.rev===state.rev,'FENCE');
      requireThat(!state.game.over,'FINISHED');
      requireThat(skip?actor===state.host:actor===state.game.current,'ACTOR');
      requireThat(skip?now()>=state.deadline:now()<state.deadline,'CLOCK');
      const event={room:state.room,epoch:state.epoch,rev:state.rev+1,actor:state.game.current,
        kind:skip?'skip':'roll',...(skip?{}:{dice:1+random(6),salt:random(2**32)}),deadline:now()+TURN_MS};
      const derived=apply(rules,state,event);
      const receipt=await sign('event',event);
      state=derived;audit.committedEvents++;
      if(derived.game.over&&!ledger.has(state.room)){
        ledger.set(state.room,{winner:state.game.winner,points:state.game.players.map(p=>p.score)});
        audit.settlements++;
      }
      return receipt;
    });
  }
  // Lab-only simulated disconnect oracle. NOT a public endpoint.
  function migrateAfterConfirmedLoss(live){
    return serial(async()=>{
      requireThat(!live.includes(state.host),'HOST_STILL_ACTIVE');
      const replacement={...state,epoch:state.epoch+1,host:nextSeat(live)};
      checkSnapshot(state,replacement);
      const signed=await sign('snapshot',replacement);
      state=replacement;
      return signed;
    });
  }
  return {publicKey,tokens,submit,migrateAfterConfirmedLoss,
    snapshot:()=>serial(()=>sign('snapshot',state)),audit,ledger};
}
