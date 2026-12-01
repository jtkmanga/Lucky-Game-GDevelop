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
const lab=await boot(),dir=await mkdtemp(join(tmpdir(),'lucky-seat-game-'));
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
 const invoke=(i,method,...args)=>evaluate(scopes[i],'globalThis.seat.'+method+'(...'+JSON.stringify(args)+')');
 const s=[0,1,2,3];
 for(const i of s){
  const {browserContextId}=await cmd('Target.createBrowserContext');
  const {targetId}=await cmd('Target.createTarget',{url:'about:blank',browserContextId});
  const {sessionId}=await cmd('Target.attachToTarget',{targetId,flatten:true});scopes.push(sessionId);
  await cmd('Page.navigate',{url:lab.origin},sessionId);
  await wait(async()=>await evaluate(sessionId,'location.origin')===lab.origin);
  if(i===0)assert.equal(await evaluate(sessionId,'import("/browser-seat-qa/page.mjs").then(m=>m.connect()).then(()=>false,()=>true)'),true);
  await evaluate(sessionId,'import("/browser-seat-qa/page.mjs").then(async m=>{globalThis.moduleQa=m;globalThis.seat=await m.connect('+JSON.stringify(lab.invitations[i])+');return seat.seat;})').then(x=>assert.equal(x,i));
 }
 assert.equal(await evaluate(scopes[0],'moduleQa.connect().then(()=>false,()=>true)'),true); // one active socket per seat
 lab.start();
 await wait(async()=> (await lab.inspect()).metrics.probeAck>=2);
 let rtc=false,rtcOutcome='connected';
 try{
  for(const i of [1,2,3]){
   const offer=await invoke(0,'offer',i);
   const answer=await invoke(i,'answer',0,offer);await invoke(0,'useAnswer',i,answer);
  }
  await wait(async()=> (await Promise.all([1,2,3].map(i=>invoke(0,'open',i)))).every(Boolean),1100);
  rtc=true;
 }catch(e){
  if(!/QA_WAIT|setLocalDescription|setRemoteDescription/i.test(e.message))throw e;
  rtcOutcome=e.message==='QA_WAIT'?'channel-timeout':'description-rejected';
 }
 const rtcFacts=await Promise.all(s.map(i=>invoke(i,'rtcFacts')));
 for(let rev=0;rev<2;rev++){
  const b=await invoke(rev,'roll');await invoke(0,'accept',b);
  const direct=rtc?(rev===1?[1,2]:[1,2,3]):[];
  for(const i of direct)await invoke(0,'forward',i,b);
  if(direct.length)await wait(async()=> (await Promise.all(direct.map(i=>invoke(i,'state')))).every(x=>x.rev===rev+1));
  for(const i of [1,2,3].filter(x=>!direct.includes(x)))await invoke(i,'repair');
 }
 // Hold one committed turn. Observer seat 1 repairs it over WSS before migration;
 // seat 3 remains behind to exercise the guarded full-state path.
 const third=await invoke(2,'roll');await invoke(0,'accept',third);await invoke(2,'accept',third);
 await invoke(1,'begin');await invoke(0,'off');await invoke(1,'repair');
 await wait(async()=>await invoke(1,'moved'));
 const paths=await Promise.all([1,2,3].map(i=>invoke(i,'recover')));
 assert.deepEqual(paths,['compact','compact','full']);
 const fourth=await invoke(3,'roll');await invoke(3,'accept',fourth);
 await invoke(1,'repair');await invoke(1,'markPlayable');await invoke(2,'repair');
 await invoke(0,'recover');
 const states=await Promise.all(s.map(i=>invoke(i,'state')));
 states.forEach(state=>assert.deepEqual(state,states[0]));
 assert.equal(states[0].rev,4);assert.equal(states[0].epoch,2);assert.equal(states[0].host,1);
 // Close the former host's socket; reconnect using its still-valid seat session.
 await invoke(0,'close');await wait(async()=> (await lab.inspect()).sockets===3);
 await evaluate(scopes[0],'moduleQa.connect().then(x=>{globalThis.seat=x;return x.seat;})').then(x=>assert.equal(x,0));
 assert.deepEqual(await invoke(0,'state'),states[0]);
 const verified=await invoke(1,'report',true),end=await lab.inspect();
 assert.equal(end.sockets,4);assert.equal(end.metrics.migrations,1);assert.equal(end.metrics.rolls,4);
 assert.equal(end.metrics.denied,2);assert.equal(end.metrics.admitted,5);assert.ok(verified.verifiedPlayed&&verified.wssRepairMs<verified.hostSwitchMs);
 assert.deepEqual(end.state,states[0]);
 console.log(JSON.stringify({scope:'four actual Chromium browser contexts; lab-only TLS, native RTC best-effort; signed game turns',
  rtcDirectConnected:rtc,rtcOutcome,rtcFacts,boardRevisions:4,report:verified,recoveredPaths:paths,sameSeatReconnect:true,metrics:end.metrics}));
}finally{
 cdp?.terminate();if(browser&&browser.exitCode===null){browser.kill('SIGTERM');await once(browser,'exit');}
 await lab.close();await rm(dir,{recursive:true,force:true});
}
