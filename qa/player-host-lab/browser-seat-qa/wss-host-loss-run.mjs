import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createPublicKey,createHash} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {setTimeout as sleep} from 'node:timers/promises';
import {boot} from './server.mjs';
const {WebSocket}=createRequire(import.meta.url)(process.env.LUCKY_WS_PATH??'ws');
const chrome=process.env.LUCKY_CHROMIUM;
assert.ok(chrome?.startsWith('/'));
const wssOnly=process.env.LUCKY_LAB_WSS_ONLY==='1';
const externalStun=process.env.LUCKY_HOST_PUBLIC_STUN==='1';
const reconnect=process.env.LUCKY_LAB_RECONNECT==='1', longOffline=process.env.LUCKY_LAB_RECONNECT==='long', stale=process.env.LUCKY_LAB_RECONNECT==='stale';
const lab=await boot({operator:true,wssOnly,labDenyFirstSeat:2,labAutoHostLoss:true,labDropFirstDirect:!reconnect&&!longOffline,labDisconnectAfterFirst:reconnect,labOfflineSeatMs:longOffline?8500:0,labSuppressPong:stale,labExternalStun:externalStun}),dir=await mkdtemp(join(tmpdir(),'lucky-seat-game-'));
const spki=createHash('sha256').update(createPublicKey(lab.cert).export({type:'spki',format:'der'})).digest('base64');
let browser,cdp;
try{
 browser=spawn(chrome,[...(externalStun?['--headless=new']:[]),'--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--no-first-run','--remote-debugging-port=0',
  '--user-data-dir='+dir,'--ignore-certificate-errors-spki-list='+spki,'about:blank'],{stdio:['ignore','ignore','pipe']});
 browser.stderr.resume();let endpoints;
 for(let i=0;i<(externalStun?250:100);i++){
  try{endpoints=(await readFile(join(dir,'DevToolsActivePort'),'utf8')).trim().split('\n');if(endpoints.length===2)break;}catch{}
  if(browser.exitCode!==null)throw Error('BROWSER_START');
  await sleep(60);
 }
 assert.equal(endpoints?.length,2);
 cdp=new WebSocket('ws://127.0.0.1:'+endpoints[0]+endpoints[1]);cdp.on('error',()=>{});await once(cdp,'open');
 const tasks=new Map();let sequence=0;
 cdp.on('message',raw=>{const m=JSON.parse(raw),f=tasks.get(m.id);if(f){tasks.delete(m.id);m.error?f.reject(Error('CDP_COMMAND:'+m.error.message)):f.resolve(m.result);}});
 const cmd=(method,params={},sessionId)=>new Promise((resolve,reject)=>{
  const id=++sequence;tasks.set(id,{resolve,reject});cdp.send(JSON.stringify({id,method,params,sessionId}));
 });
 const scopes=[];
 const evaluate=async (scope,expression)=>{
  const x=await cmd('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},scope);
  if(x.exceptionDetails)throw Error(x.result?.description?.split('\n')[0]??'JS_ERROR');
  return x.result?.value;
 };
 async function wait(fn,max=3600){
  const end=performance.now()+max;
  do{const x=await fn();if(x)return x;await sleep(10);}while(performance.now()<end);
  throw Error('QA_WAIT');
 }
 const s=[0,1,2,3];
 const at=(i,expression)=>evaluate(scopes[i],expression);
 for(const i of s){
  const browserContextId=undefined; // Same browser profile, distinct cookie names and per-tab seat.
  const {targetId}=await cmd('Target.createTarget',{url:'about:blank',browserContextId});
  const {sessionId}=await cmd('Target.attachToTarget',{targetId,flatten:true});scopes.push(sessionId);
  await cmd('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true},sessionId);
  await cmd('Page.navigate',{url:lab.origin},sessionId);
  await wait(async()=>await at(i,'Boolean(document.querySelector("#join")?.onsubmit)'));
  const ready=await at(i,'document.querySelector("#invite").value='+JSON.stringify(lab.invitations[i])+';document.querySelector("#join").requestSubmit();true');
  assert.equal(ready,true);
  await wait(async()=>await at(i,'document.querySelector("#game")?.hidden===false'));
  assert.equal(await at(i,'document.documentElement.scrollWidth<=innerWidth'),true);
 }
 await wait(async()=>await at(0,'!document.querySelector("#play").disabled'));
 const settleMs=[];
 const reportAt=i=>at(i,`new Promise((resolve,reject)=>{
  const download=URL.createObjectURL; URL.createObjectURL=blob=>{
   blob.text().then(t=>resolve(JSON.parse(t)),reject);
   return download.call(URL,blob);
  };
  try{document.querySelector("#export").click();}
 finally{URL.createObjectURL=download;}
 })`);
 if(process.env.LUCKY_HOST_PREFLIGHT==='1'){
  const offers=await wait(async()=>{
   const a=await Promise.all(s.map(reportAt));
   return a[0].rtc?.offersSent===3&&a[0].rtc?.answersReceived===3?a:null;
  });
  await sleep(externalStun?7500:3200);
  const reports=await Promise.all(s.map(reportAt));
  const after=await lab.inspect();
  assert.equal(after.state.rev,0);
  assert.equal(after.metrics.signals,6);
  const seatTraces=reports.map((r,i)=>({seat:i,...r.rtc}));
  let browserDirect=null;
  if(externalStun){
   await at(0,'document.querySelector("#play").click()');
   await wait(async()=> (await lab.inspect()).state.rev===1);
   await wait(async()=> (await Promise.all(s.map(n=>at(n,'document.querySelector("#room").textContent')))).every(x=>x.endsWith('revision 1')));
   const settled=await Promise.all(s.map(reportAt));
   const boards=await Promise.all(s.map(n=>at(n,'document.querySelector("#score").textContent')));
   assert.equal(new Set(boards).size,1);
   browserDirect={p2p:0,wss:0,snapshot:0,missing:0};
   for(const a of settled.slice(1))for(const k of Object.keys(browserDirect))browserDirect[k]+=a.transport[k];
   if(seatTraces[0].links.every(x=>x.channel==='open'))assert.ok(browserDirect.p2p>0);
  }
  console.log(JSON.stringify({scope:externalStun?'Chromium QA preflight with public STUN, app loopback only':'isolated Chromium operator host preflight; no STUN, no outbound traffic',offers:offers[0].rtc.offersSent,
    signals:after.metrics.signals,iceFramesIncludingEnds:after.metrics.iceSignals,seatTraces,browserDirect}));
 }else{
 let sameEpochReoffer=null;
 for(const i of s){
   await wait(async()=>await at(i,'!document.querySelector("#play").disabled'));
   const start=performance.now();
   await at(i,'document.querySelector("#play").click()');
   await wait(async()=> (await Promise.all(s.map(n=>at(n,'document.querySelector("#room").textContent')))).every(x=>x.endsWith('revision '+(i+1))),longOffline?17000:3600);
   settleMs.push(+(performance.now()-start).toFixed(1));
   if(i===0&&longOffline){
    const g=await lab.inspect();assert.equal(g.state.epoch,1);assert.equal(g.state.host,0);
    sameEpochReoffer=await wait(async()=>{
     const a=await reportAt(3);
     return a.rtc?.offersReceived===1&&a.rtc?.answersSent===1?a.rtc:false;
    });
    const host=(await reportAt(0)).rtc;
    assert.equal(host.rebinds,1);assert.equal(host.offersSent,4);assert.equal(host.answersReceived,4);
   }
   if(i===0&&stale){await wait(async()=> (await lab.inspect()).metrics.staleSockets===1,8500);await wait(async()=> (await lab.inspect()).metrics.admitted===5);}
   if(i===2)await wait(async()=> (await lab.inspect()).metrics.migrations===1);
 }
 const routes=await Promise.all(s.map(i=>at(i,'Object.fromEntries(["p2p","wss","snapshot","missing"].map(k=>[k,Number(document.getElementById(k).textContent)]))')));
 const audits=await Promise.all(s.map(reportAt));
 const timings=audits.map(a=>a.timing);
 const boards=await Promise.all(s.map(i=>at(i,'document.querySelector("#score").textContent')));
 assert.equal(new Set(boards).size,1);
 const game=await lab.inspect();assert.equal(game.metrics.rolls,4);assert.equal(game.sockets,4);assert.equal(game.state.rev,4);
 assert.equal(game.metrics.migrations,1);assert.equal(game.state.host,1);
 assert.equal(game.metrics.denied,1);
 assert.equal(game.metrics.repairs,reconnect||longOffline||wssOnly?0:1);
 assert.equal(timings[2].repairRequested,reconnect||longOffline||wssOnly?0:1);
 assert.equal(timings[2].repairRequestToVerifiedMs.length,reconnect||longOffline||wssOnly?0:1);
 assert.equal(timings.flatMap(t=>t.pushArrivalToDomMs).length,wssOnly?16:reconnect?14:13);
 assert.deepEqual(audits[0].resume,{recoveredConnections:reconnect?1:0,skippedWhileOffline:reconnect?1:0});
 if(stale)assert.deepEqual(audits[3].resume,{recoveredConnections:1,skippedWhileOffline:0});
 if(longOffline){
  assert.deepEqual(audits[3].resume,{recoveredConnections:1,skippedWhileOffline:1});
  assert.ok(game.metrics.labOfflineDenials>=3);
 } 
 assert.ok(game.metrics.pushed>=12);
 assert.ok(routes.every(x=>x.missing===0&&x.snapshot===0));
 const totals=routes.reduce((a,b)=>Object.fromEntries(Object.keys(a).map(k=>[k,a[k]+b[k]])),{p2p:0,wss:0,snapshot:0,missing:0});
 assert.equal(totals.wss+totals.p2p,wssOnly?16:longOffline?13:14);
 if(wssOnly){assert.equal(totals.p2p,0);assert.equal(game.metrics.signals,0);assert.equal(game.metrics.iceSignals,0);}
 console.log(JSON.stringify({scope:wssOnly?'WSS-only QA; no browser ICE or P2P; host stall induced':longOffline?'four Chromium loopback seats; web socket reconnect refused for 8.5 seconds':reconnect?'four Chromium loopback seats; actor disconnected after commit but before acknowledgment, then host app loss':'four Chromium loopback browser seats; induced loss of host application while WSS stays live',seats:4,turns:4,
  oneTimeSeatRecoveredAfter503:true,hostMigrationCount:game.metrics.migrations,finalRevision:game.state.rev,boardAgrees:true,
  lastPositions:game.state.game.players.map(x=>x.pos),wsPushFrames:game.metrics.pushed,convergenceWallMs:settleMs,timings,totals,resume:audits[longOffline?3:0].resume,offlineUpgradeDenials:game.metrics.labOfflineDenials,sameEpochReoffer,staleSockets:game.metrics.staleSockets,staleResume:stale?audits[3].resume:undefined}));

}
}finally{
 cdp?.terminate();if(browser&&browser.exitCode===null){browser.kill('SIGTERM');await once(browser,'exit');}
 await lab.close();await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100});
}
