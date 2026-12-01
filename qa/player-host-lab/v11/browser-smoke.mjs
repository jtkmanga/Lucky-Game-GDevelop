// Disposable synthetic browser fixture. Always binds loopback, never provisions a service.
import assert from 'node:assert/strict';
import https from 'node:https';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes,createHash,createPublicKey,timingSafeEqual} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {setTimeout as sleep} from 'node:timers/promises';
const {WebSocket,WebSocketServer}=createRequire(import.meta.url)(process.env.LUCKY_WS_PATH??'ws');
const key=await readFile(process.env.LUCKY_LAB_TLS_KEY),cert=await readFile(process.env.LUCKY_LAB_TLS_CERT);
const chrome=process.env.LUCKY_CHROMIUM;
assert.ok(chrome?.startsWith('/'));
const spki=createHash('sha256').update(createPublicKey(cert).export({type:'spki',format:'der'})).digest('base64');
const code=randomBytes(24).toString('hex'), cookie=randomBytes(24).toString('hex');
let admitted=false, admittedAt=0, denied=0, upgrades=0, origin='', browser, cdp;
const assets=new Map([
 ['/browser-page.mjs',new URL('./browser-page.mjs',import.meta.url)],
 ['/browser-evidence.mjs',new URL('./browser-evidence.mjs',import.meta.url)],
 ['/v10/mobile-evidence.mjs',new URL('../v10/mobile-evidence.mjs',import.meta.url)]]);
const server=https.createServer({key,cert},async(req,res)=>{
 res.setHeader('Cache-Control','no-store');
 res.setHeader('Referrer-Policy','no-referrer');
 if(req.method==='GET'&&req.url==='/')return res.writeHead(200,{'Content-Type':'text/html'}).end('<title>Private synthetic QA</title>');
 if(req.method==='GET'&&assets.has(req.url))return res.writeHead(200,{'Content-Type':'text/javascript'}).end(await readFile(assets.get(req.url)));
 if(req.url==='/admit'&&req.method==='POST'&&req.headers.origin===origin&&!admitted){
  let b='';for await(const c of req){b+=c;if(b.length>48)return res.writeHead(413).end();}
  if(/^[0-9a-f]{48}$/.test(b)&&timingSafeEqual(Buffer.from(b),Buffer.from(code))){
   admitted=true;admittedAt=performance.now();
   return res.writeHead(204,{'Set-Cookie':'__Host-luckyQA='+cookie+'; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=30'}).end();
  }
 }
 res.writeHead(403).end();
});
const wss=new WebSocketServer({noServer:true,maxPayload:8,perMessageDeflate:false});
server.on('upgrade',(r,s,h)=>{
 if(r.url!=='/qa'||r.headers.origin!==origin||r.headers.cookie!=='__Host-luckyQA='+cookie||!admitted||
    performance.now()-admittedAt>30000||upgrades){
  denied++;s.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return;
 }
 upgrades++;
 wss.handleUpgrade(r,s,h,ws=>{
  ws.on('error',()=>{});
  ws.once('message',async b=>{
   if(b.toString()!=='RUN')return ws.close(1008,'QA');
   const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
   const key=await crypto.subtle.exportKey('jwk',pair.publicKey),payload=JSON.stringify({rev:4,epoch:2});
   const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,new TextEncoder().encode(payload));
   for(const phase of ['repaired','switched','result']){
    await sleep(25);if(ws.readyState!==1)return;
    ws.send(JSON.stringify(phase==='result'?{phase,key,payload,signature:Buffer.from(sig).toString('base64')}:{phase}));
   }
  });
 });
});
const dir=await mkdtemp(join(tmpdir(),'lucky-browser-qa-'));
try{
 server.listen(0,'127.0.0.1');await once(server,'listening');origin='https://127.0.0.1:'+server.address().port;
 browser=spawn(chrome,['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--no-first-run',
  '--remote-debugging-port=0','--user-data-dir='+dir,'--ignore-certificate-errors-spki-list='+spki,'about:blank'],
  {stdio:['ignore','ignore','pipe']});
 browser.stderr.resume();let active;
 for(let i=0;i<100;i++){
  try{active=(await readFile(join(dir,'DevToolsActivePort'),'utf8')).split('\n')[0];if(active)break;}catch{}
  if(browser.exitCode!==null)throw Error('BROWSER_START');
  await sleep(60);
 }
 assert.ok(active,'BROWSER_PORT');
 const devtools=await (await fetch('http://127.0.0.1:'+active+'/json/list')).json();
 cdp=new WebSocket(devtools.find(x=>x.type==='page').webSocketDebuggerUrl);
 cdp.on('error',()=>{});await once(cdp,'open');
 const callbacks=new Map();let sequence=0;
 cdp.on('message',raw=>{const m=JSON.parse(raw),f=callbacks.get(m.id);if(f){callbacks.delete(m.id);m.error?f.reject(Error('CDP_COMMAND')):f.resolve(m.result);}});
 const cmd=(method,params={})=>new Promise((resolve,reject)=>{
  const id=++sequence;callbacks.set(id,{resolve,reject});cdp.send(JSON.stringify({id,method,params}));
 });
 await cmd('Page.enable');await cmd('Page.navigate',{url:origin});
 let location;
 for(let i=0;i<50;i++){
  location=(await cmd('Runtime.evaluate',{expression:'location.origin',returnByValue:true})).result?.value;
  if(location===origin)break;await sleep(50);
 }
 assert.equal(location,origin);
 const run=await cmd('Runtime.evaluate',{expression:'import("/browser-page.mjs").then(m=>m.launchSyntheticQA('+JSON.stringify(code)+'))',
  awaitPromise:true,returnByValue:true});
 if(run.exceptionDetails)throw Error(run.result?.description??'BROWSER_JS');
 const result=run.result.value;
 assert.ok(result.deniedWithoutCookie&&result.verifiedTransport&&result.row.verifiedPlayed);
 assert.equal(result.row.evidence,'synthetic');assert.equal(result.row.server,'isolated-local');
 assert.equal(upgrades,1);assert.equal(denied,1);
 assert.ok(result.row.wssRepairMs<result.row.hostSwitchMs&&result.row.hostSwitchMs<result.row.firstPlayableMs);
 console.log(JSON.stringify({scope:'real Chromium, synthetic desktop loopback only',admitted:upgrades,denied,...result}));
}finally{
 cdp?.terminate();if(browser&&browser.exitCode===null){browser.kill('SIGTERM');await once(browser,'exit');}
 for(const s of wss.clients)s.terminate();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});
}
