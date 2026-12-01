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
const lab=await boot({operator:true,labDenyFirstSeat:2}),dir=await mkdtemp(join(tmpdir(),'lucky-seat-game-'));
const spki=createHash('sha256').update(createPublicKey(lab.cert).export({type:'spki',format:'der'})).digest('base64');
let browser,cdp;
try{
 browser=spawn(chrome,['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--no-first-run','--remote-debugging-port=0',
  '--user-data-dir='+dir,'--ignore-certificate-errors-spki-list='+spki,'about:blank'],{stdio:['ignore','ignore','pipe']});
 browser.stderr.resume();let endpoints;
 for(let i=0;i<100;i++){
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
 for(const i of [0,1]){
   assert.equal(await at(i,'!document.querySelector("#play").disabled'),true);
   await at(i,'document.querySelector("#play").click()');
   await wait(async()=> (await Promise.all(s.map(n=>at(n,'document.querySelector("#room").textContent')))).every(x=>x.endsWith('revision '+(i+1))));
 }
 const routes=await Promise.all(s.map(i=>at(i,'Object.fromEntries(["p2p","wss","missing"].map(k=>[k,Number(document.getElementById(k).textContent)]))')));
 assert.deepEqual(routes[0],{p2p:0,wss:0,missing:0});
 for(const route of routes.slice(1))assert.equal(route.p2p+route.wss,2);
 assert.ok(routes.every(x=>x.missing===0));
 const game=await lab.inspect();assert.equal(game.metrics.rolls,2);assert.equal(game.sockets,4);assert.equal(game.state.rev,2);assert.equal(game.metrics.denied,1);
 console.log(JSON.stringify({scope:'native Chromium UI with 390 px viewport on loopback; not physical mobiles',seats:4,oneTimeSeatRecoveredAfter503:true,rolledThroughUI:2,
  routes,totals:routes.reduce((a,b)=>Object.fromEntries(Object.keys(a).map(k=>[k,a[k]+b[k]])),{p2p:0,wss:0,missing:0})}));

}finally{
 cdp?.terminate();if(browser&&browser.exitCode===null){browser.kill('SIGTERM');await once(browser,'exit');}
 await lab.close();await rm(dir,{recursive:true,force:true});
}
