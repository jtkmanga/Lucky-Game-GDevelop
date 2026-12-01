import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {startLab} from './server.mjs';

const rulesPath=resolve(process.env.LUCKY_RULES_PATH);
const chrome=process.env.LUCKY_CHROMIUM??'chromium';
const dir=await mkdtemp(join(tmpdir(),'lucky-p2p-chrome-'));
const localTurn=process.env.LUCKY_LOCAL_TURN_PORT?{
 urls:'turn:127.0.0.1:'+process.env.LUCKY_LOCAL_TURN_PORT+'?transport=udp',
 username:process.env.LUCKY_LOCAL_TURN_USER,credential:process.env.LUCKY_LOCAL_TURN_PASS
}:undefined;
const lab=await startLab({rulesPath,turn:localTurn});
const flags=['--headless','--remote-debugging-pipe','--disable-background-networking',
 '--disable-features=WebRtcHideLocalIpsWithMdns','--disable-component-update','--disable-sync','--metrics-recording-only','--no-first-run',
 '--no-default-browser-check','--no-proxy-server','--disable-gpu','--user-data-dir='+dir,
 ...(process.env.LUCKY_CHROMIUM_NO_SANDBOX==='1'?['--no-sandbox']:[]),'about:blank'];
const c=spawn(chrome,flags,{stdio:['ignore','ignore','pipe','pipe','pipe']});
let stderr='';c.stderr.on('data',b=>{stderr=(stderr+b.toString()).slice(-6000);});
const cdpIn=c.stdio[3],cdpOut=c.stdio[4],pending=new Map();
const end=once(c,'exit');end.catch(()=>{});
let next=0,buffer='';
cdpOut.on('data',chunk=>{
 buffer+=chunk.toString();
 for(let p;(p=buffer.indexOf('\0'))!==-1;){
  const raw=buffer.slice(0,p);buffer=buffer.slice(p+1);
  const msg=JSON.parse(raw);const x=pending.get(msg.id);if(!x)continue;
  pending.delete(msg.id);clearTimeout(x.timer);
  if(msg.error)x.reject(Error(msg.error.message));else x.resolve(msg.result);
 }
});
cdpIn.on('error',()=>{});
function call(method,params={},sessionId){
 return Promise.race([end.then(()=>{throw Error('Chrome stopped: '+stderr);}),new Promise((res,rej)=>{
  const id=++next,timer=setTimeout(()=>{pending.delete(id);rej(Error('Browser command timed out: '+method));},6000);
  pending.set(id,{timer,reject:rej,resolve:res});cdpIn.write(JSON.stringify({id,method,params,sessionId})+'\0');
 })]);
}
try{
 const version=await call('Browser.getVersion');
 const target=await call('Target.createTarget',{url:lab.origin+'/'+(localTurn?'#relay':'')});
 const {sessionId}=await call('Target.attachToTarget',{targetId:target.targetId,flatten:true});
 const dom=async expression=>(await call('Runtime.evaluate',{expression,returnByValue:true},sessionId)).result.value;
 const ready=performance.now()+6000;
 while(!await dom("typeof document.querySelector('#start')?.onclick==='function'")){
  assert.ok(performance.now()<ready,'lab page JS not loaded');await sleep(30);
 }
 await dom("document.querySelector('#start').click(); true");
 const timeout=performance.now()+25000;
 let parsed;
 while(!parsed){
  const raw=await dom("document.querySelector('#result')?.textContent");
  if(raw?.startsWith('{')){parsed=JSON.parse(raw);break;}
  assert.ok(performance.now()<timeout,'RTC lab took too long');await sleep(40);
 }
 assert.equal(parsed.ok,true,parsed.error);
 const targetType=localTurn?'relay':'host';
 for(const p of [parsed.pure,parsed.hybrid]){
   assert.equal(p.fabric,'rtc');assert.equal(p.survivors,3);assert.ok(p.finalRevision>=18);
   assert.equal(p.ice.length,5);assert.equal(p.iceFinal.length,5);
   assert.ok(p.ice.every(x=>x.local===targetType&&x.remote===targetType),JSON.stringify(p.ice));
   assert.ok(p.iceFinal.every(x=>x.sent>0));
   assert.ok(p.skips>0);
 }
 assert.equal(parsed.pure.retainedAccepted,false);assert.equal(parsed.hybrid.retainedAccepted,true);
 assert.equal(parsed.audit.dbCalls,0);
 console.log(JSON.stringify({engine:version.product,path:targetType,...parsed,http:lab.metrics}));
}finally{
 if(c.exitCode===null&&c.signalCode===null)c.kill('SIGTERM');
 await Promise.race([end.catch(()=>{}),sleep(1200)]);
 if(c.exitCode===null&&c.signalCode===null)c.kill('SIGKILL');
 for(const x of pending.values()){clearTimeout(x.timer);x.reject(Error('Browser closed'));}
 await lab.close();await rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100});
}
