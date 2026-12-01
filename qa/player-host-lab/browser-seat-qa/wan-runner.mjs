// GitHub-hosted QA runner. Sends no token, receipt, invite or address to logs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

const {QA_WAN_ORIGIN:origin,QA_WAN_AUDIENCE:aud,QA_WAN_ROLE:role,LUCKY_CHROMIUM:chrome}=process.env;
assert.match(origin??'',/^https:\/\/[a-z0-9-]+\.up\.railway\.app$/);
assert.match(aud??'',/^lucky-wan:[a-f0-9-]{36}$/);
assert.ok(['host','peer'].includes(role)&&chrome?.startsWith('/'));
const api=new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
api.searchParams.set('audience',aud);
const tokenResponse=await fetch(api,{headers:{Authorization:'Bearer '+process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN},signal:AbortSignal.timeout(7000)});
assert.equal(tokenResponse.status,200,'QA_OIDC_PROVIDER');
const {value}=await tokenResponse.json();
async function wan(path){
 const r=await fetch(origin+'/wan/'+path,{method:'POST',headers:{Authorization:'Bearer '+value},redirect:'error',signal:AbortSignal.timeout(9000)});
 assert.equal(r.status,200,'QA_WAN_'+path.toUpperCase());
 return r.json();
}
const dir=await mkdtemp(join(tmpdir(),'lucky-wan-browser-'));
let browser,cdp;
const t0=performance.now();
async function until(fn,ms,label){
 const end=performance.now()+ms;
 do {const x=await fn();if(x)return x;await sleep(100);}while(performance.now()<end);
 throw Error(label);
}
try{
 const invited=await wan(role),expected=role==='host'?[0,2,3]:[1];
 assert.deepEqual(invited.map(x=>x.seat),expected);
 assert.ok(invited.every(x=>/^[0-9a-f]{48}$/.test(x.code)));
 browser=spawn(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--no-first-run',
  '--remote-debugging-port=0','--user-data-dir='+dir,'about:blank'],{stdio:'ignore'});
 const endpoints=await until(async()=>{
  if(browser.exitCode!==null)throw Error('BROWSER_START');
  try{const a=(await readFile(join(dir,'DevToolsActivePort'),'utf8')).trim().split('\n');return a.length===2?a:null;}catch{return null;}
 },18000,'BROWSER_PORT');
 cdp=new WebSocket('ws://127.0.0.1:'+endpoints[0]+endpoints[1]);
 await new Promise((resolve,reject)=>{cdp.addEventListener('open',resolve,{once:true});cdp.addEventListener('error',()=>reject(Error('CDP_OPEN')),{once:true});});
 const jobs=new Map();let seq=0;
 cdp.addEventListener('message',e=>{const m=JSON.parse(e.data),done=jobs.get(m.id);if(done){jobs.delete(m.id);clearTimeout(done.timer);m.error?done.reject(Error('CDP_CALL')):done.resolve(m.result);}});
 function cmd(method,params={},sessionId){
  return new Promise((resolve,reject)=>{
   const id=++seq,timer=setTimeout(()=>{jobs.delete(id);reject(Error('CDP_TIMEOUT'));},7500);
   jobs.set(id,{resolve,reject,timer});cdp.send(JSON.stringify({id,method,params,sessionId}));
  });
 }
 const tabs=new Map();
 async function evalTab(i,expression){
  const r=await cmd('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},tabs.get(i));
  if(r.exceptionDetails)throw Error('CDP_PAGE_EXCEPTION');
  return r.result.value;
 }
 for(const {seat,code} of invited){
  const {targetId}=await cmd('Target.createTarget',{url:'about:blank'});
  const {sessionId}=await cmd('Target.attachToTarget',{targetId,flatten:true});tabs.set(seat,sessionId);
  await cmd('Page.navigate',{url:origin+'/'},sessionId);
  await until(()=>evalTab(seat,'Boolean(document.querySelector("#join")?.onsubmit)'),7000,'QA_PAGE');
  await evalTab(seat,'document.querySelector("#invite").value='+JSON.stringify(code)+';document.querySelector("#join").requestSubmit();true');
  await until(()=>evalTab(seat,'document.querySelector("#game")?.hidden===false'),8000,'QA_ADMISSION');
 }
 const audit=i=>evalTab(i,`new Promise((resolve,reject)=>{
  const native=URL.createObjectURL; URL.createObjectURL=blob=>{
   blob.text().then(t=>resolve(JSON.parse(t)),reject);
   return native.call(URL,blob);
  };
  try{document.querySelector("#export").click();}finally{URL.createObjectURL=native;}
 })`);
 const main=expected[0];
 await until(()=>evalTab(main,'document.querySelector("#status").textContent==="พร้อมทดสอบ"'),140000,'QA_ROOM_NOT_READY');
 if(role==='host'){
  const end=performance.now()+8500;
  let report;
  do{
   report=await audit(0);
   if(report.rtc.links.find(x=>x.seat===1)?.channel==='open')break;
   await sleep(150);
  }while(performance.now()<end);
  await until(()=>evalTab(0,'!document.querySelector("#play").disabled'),2000,'QA_HOST_TURN');
  await evalTab(0,'document.querySelector("#play").click();true');
 }
 await until(async()=> (await audit(main)).observedRevision===1,140000,'QA_RECEIPT');
 const check=await wan('check'), first=await audit(main);
 const firstBoard=await evalTab(main,'document.querySelector("#score").textContent');
 const counterpart=role==='host'?1:0;
 const linkOf=row=>row.rtc.links.find(x=>x.seat===counterpart);
 const t1=performance.now();
 let row=first,terminalAtMs=null,directAtMs=null,lastRoll=-1,actualTurns=0;
 while(performance.now()-t1<38000){
  row=await audit(main);
  const link=linkOf(row),elapsed=performance.now()-t1;
  if(terminalAtMs===null&&['failed','closed'].includes(link?.connection))terminalAtMs=+elapsed.toFixed(1);
  if(directAtMs===null&&row.transport.p2p>0&&role==='peer')directAtMs=+elapsed.toFixed(1);
  if(row.observedRevision<5&&row.observedRevision!==lastRoll){
   for(const i of expected){
    if(await evalTab(i,'!document.querySelector("#play").disabled')){
     lastRoll=row.observedRevision;
     await evalTab(i,'document.querySelector("#play").click();true');
     actualTurns++;break;
    }
   }
  }
  await sleep(400);
 }
 row=await audit(main);
 const peer=linkOf(row);
 const other=role==='host'?await Promise.all([2,3].map(async i=>({seat:i,transport:(await audit(i)).transport}))):[];
 const board=await evalTab(main,'document.querySelector("#score").textContent');
 console.log(JSON.stringify({role,distinctIpv4Prefixes:check.distinctIpv4Prefixes,revision:row.observedRevision,board,firstBoard,firstTransport:first.transport,
  transport:row.transport,timing:row.timing,link:peer??null,other,actualTurns,terminalAtMs,directAtMs,
  observationAfterFirstMs:+(performance.now()-t1).toFixed(1),elapsedMs:+(performance.now()-t0).toFixed(1)}));
 if(role==='peer'&&(!check.distinctIpv4Prefixes||!row.transport.p2p||!peer?.selectedPair||
    [peer.selectedPair.local,peer.selectedPair.remote].some(t=>!t||t==='relay')))process.exitCode=3;

}finally{
 cdp?.close();if(browser&&browser.exitCode===null){browser.kill('SIGTERM');await once(browser,'exit').catch(()=>{});}
 await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100});
}
