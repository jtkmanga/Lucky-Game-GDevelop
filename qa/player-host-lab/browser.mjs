import {scenario} from './scenario.mjs';
import {memoryPair,rtcPair} from './transport.mjs';

export async function request(base,path,body,token){
  const r=await fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},
    body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(4000)});
  const out=await r.json();
  if(!r.ok)throw Error(out.error);
  return out;
}
export async function exercise({base='',rules,rtc=true,rtcConfig,makePair:pairOverride}){
  const send=(...args)=>request(base,...args),fixture=await send('/fixture',{});
  let pureNow=fixture.now,hybridNow=fixture.now;
  const makePair=pairOverride??(rtc? signal=>rtcPair(signal,rtcConfig):memoryPair);
  const pure=await scenario({rules,makePair,now:()=>pureNow,skipWait:async d=>{pureNow=d;}});
  const hybrid=await scenario({rules,makePair,now:()=>hybridNow,
    skipWait:async d=>{hybridNow=(await send('/driver',{kind:'clock',deadline:d},fixture.key)).now;},
    authority:{
      publicKey:fixture.publicKey,snapshot:async()=>fixture.snapshot,
      submit:(seat,intent,skip)=>send(skip?'/ask-skip':'/ask-roll',intent,fixture.tokens[seat]),
      migrate:live=>send('/driver',{kind:'migrate',live},fixture.key)
    }});
  return {pure,hybrid,audit:await send('/driver',{kind:'audit'},fixture.key)};
}
if(typeof document!=='undefined'){
 const btn=document.querySelector('#start'),out=document.querySelector('#result');
 btn.onclick=async()=>{
  btn.disabled=true;out.textContent='Running';
  try{
   const fixtureOptions=location.hash==='#relay'?await fetch('/local-turn',{cache:'no-store'}).then(r=>r.json()):null;
   out.textContent=JSON.stringify({ok:true,...await exercise({rules:globalThis.LuckyRules,rtcConfig:fixtureOptions?.rtcConfig})},null,2);
  }
  catch(e){out.textContent=JSON.stringify({ok:false,error:String(e.message)});}
 };
}
