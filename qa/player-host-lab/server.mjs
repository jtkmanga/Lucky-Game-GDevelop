import {createServer} from 'node:http';
import {readFile,realpath} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createRequire} from 'node:module';
import {createAuthority} from './authority.mjs';
import {requireThat} from './protocol.mjs';
import {timingSafeEqual,randomBytes} from 'node:crypto';

const root=path.dirname(fileURLToPath(import.meta.url));
const files=new Map(['/protocol.mjs','/transport.mjs','/scenario.mjs','/browser.mjs'].map(s=>[s,s.slice(1)]));
const html='<!doctype html><meta charset="utf-8"><title>Lucky Game private transport lab</title><button id="start">Run loopback RTC lab</button><pre id="result">Ready</pre><script src="/rules.js"></script><script type="module" src="/browser.mjs"></script>';
export async function startLab({rulesPath,port=0,turn}){
  // Only the pinned legacy rules file is served. No directory serving.
  if(turn)requireThat(/^turn:127\.0\.0\.1:[1-9][0-9]{3,4}\?transport=udp$/.test(turn.urls)&&
    /^[a-zA-Z0-9]+$/.test(turn.username)&&/^[a-zA-Z0-9]+$/.test(turn.credential),'LOCAL_TURN_ONLY');
  const ruleFile=await realpath(rulesPath);
  requireThat(path.basename(ruleFile)==='rules.js','RULES_PATH');
  const rules=createRequire(import.meta.url)(ruleFile);
  requireThat(typeof rules.turn==='function'&&typeof rules.timeout==='function','RULES_INTERFACE');
  const ruleJs=await readFile(ruleFile);
  const authByMode=new Map();
  let at=1_800_000_000_000;
  const now=()=>at;
  const runKey=randomBytes(24).toString('base64url');
  const metrics={calls:0,inBytes:0,outBytes:0,authorityInBytes:0,authorityOutBytes:0};
  let origin;
  const s=createServer(async(req,res)=>{
    const sameOrigin=req.headers.origin===undefined||req.headers.origin===origin;
    if(!sameOrigin||req.headers.host!==new URL(origin).host){res.writeHead(403).end();return;}
    const u=req.url;
    const reply=(code,result,isAction=false)=>{
      const payload=JSON.stringify(result);
      if(isAction){metrics.calls++;metrics.outBytes+=Buffer.byteLength(payload);}
      res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(payload);
    };
    try{
      if(req.method==='GET'){
        if(u==='/'){res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store',
          'Content-Security-Policy':"default-src 'none'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"}).end(html);return;}
        if(u==='/local-turn'&&turn){reply(200,{rtcConfig:{iceTransportPolicy:'relay',iceServers:[turn]}});return;}
        if(u==='/rules.js'||files.has(u)){
          res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-store'}).end(u==='/rules.js'?ruleJs:await readFile(path.join(root,files.get(u))));return;
        }
      }
      if(req.method==='POST'&&['/fixture','/ask-roll','/ask-skip','/driver'].includes(u)){
        requireThat(req.headers['content-type']==='application/json','CONTENT_TYPE');
        let size=0,parts=[];
        for await(const data of req){size+=data.length;requireThat(size<=1024,'BODY_LIMIT');parts.push(data);}
        const body=JSON.parse(Buffer.concat(parts));
        metrics.inBytes+=size;
        if(u==='/fixture'){
          // Safe only on this explicit loopback process with synthetic seats.
          requireThat(!authByMode.size,'FIXTURE_EXISTS');
          const authority=await createAuthority(rules,{now,seed:13});
          authByMode.set('hybrid',authority);
          reply(200,{tokens:authority.tokens,key:runKey,publicKey:authority.publicKey,snapshot:await authority.snapshot(),now:at});
        }else{
          const authority=authByMode.get('hybrid');requireThat(authority,'MISSING_FIXTURE');
          const token=req.headers.authorization?.match(/^Bearer ([a-zA-Z0-9_-]{32})$/)?.[1]??'';
          if(u==='/driver'){
            requireThat(token.length===runKey.length&&timingSafeEqual(Buffer.from(token),Buffer.from(runKey)),'AUTH');
            if(body.kind==='clock'){requireThat(Number.isSafeInteger(body.deadline)&&body.deadline>=at&&body.deadline<=at+20000,'CLOCK_JUMP');at=body.deadline;reply(200,{now:at});}
            else if(body.kind==='migrate')reply(200,await authority.migrateAfterConfirmedLoss(body.live));
            else if(body.kind==='audit')reply(200,{...authority.audit,ledgerEntries:authority.ledger.size});
            else requireThat(false,'DRIVER_ACTION');
          }else{
            const receipt=await authority.submit(token,body,u==='/ask-skip');
            metrics.authorityInBytes+=size;metrics.authorityOutBytes+=Buffer.byteLength(JSON.stringify(receipt));
            reply(200,receipt,true);
          }
        }
        return;
      }
      reply(404,{error:'NO_ROUTE'});
    }catch(e){
      const safe=/^[A-Z_]{1,32}$/.test(e.message)?e.message:'BAD_REQUEST';
      reply(safe==='AUTH'?401:400,{error:safe},u==='/ask-roll'||u==='/ask-skip');
    }
  });
  await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(port,'127.0.0.1',resolve);});
  origin='http://127.0.0.1:'+s.address().port;
  return {origin,metrics,close:()=>new Promise(resolve=>s.close(resolve))};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const s=await startLab({rulesPath:process.argv[2],port:Number(process.argv[3]??0)});
  console.log(s.origin);
}
