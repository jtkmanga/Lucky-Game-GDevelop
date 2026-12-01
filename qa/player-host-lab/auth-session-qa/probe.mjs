import assert from 'node:assert/strict';
import http from 'node:http';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {performance} from 'node:perf_hooks';
import {createRequire} from 'node:module';
import {gzipSync,gunzipSync} from 'node:zlib';
import {keyring,gameSessions,refreshOwner} from './session.mjs';
import {epoch,uid,sid,issuer,fixtureKey} from './fixture.mjs';
const req=createRequire(import.meta.url),{WebSocket,WebSocketServer}=req(process.env.LUCKY_WS_MODULE||'ws');
let now=epoch,vip=true;
const key=fixtureKey(), hits={keys:0,refresh:0,login:0,user:0,vip:0};
const claims={email:'demo@example.invalid',app_metadata:{provider:'google',providers:['google']},
 user_metadata:{name:'ผู้เล่นตัวอย่าง',avatar_url:'https://example.invalid/'+randomBytes(75).toString('base64url')}};
const profile={id:uid,aud:'authenticated',role:'authenticated',email:claims.email,
 app_metadata:claims.app_metadata,user_metadata:claims.user_metadata,
 identities:[{provider:'google',id:sid,user_id:uid,identity_data:claims.user_metadata}]};
const envelope=()=>({access_token:key.token(now,claims),token_type:'bearer',expires_in:3600,
 refresh_token:randomBytes(24).toString('base64url'),user:profile});
const auth=http.createServer((r,res)=>{
 const url=new URL(r.url,'http://127.0.0.1');
 let obj;
 if(url.pathname==='/auth/v1/.well-known/jwks.json'){hits.keys++;obj={keys:[key.jwk]};}
 else if(url.pathname==='/auth/v1/token'&&url.searchParams.get('grant_type')==='refresh_token'){hits.refresh++;obj=envelope();}
 else if(url.pathname==='/auth/v1/token'&&url.searchParams.get('grant_type')==='pkce'){hits.login++;obj=envelope();}
 else if(url.pathname==='/auth/v1/user'){hits.user++;obj=profile;}
 else{res.writeHead(404).end();return;}
 const payload=Buffer.from(JSON.stringify(obj));
 const gzip=r.headers['accept-encoding']==='gzip';
 const body=gzip?gzipSync(payload):payload;
 res.writeHead(200,{'Content-Type':'application/json','Content-Length':body.length,...(gzip?{'Content-Encoding':'gzip'}:{})}).end(body);
});
auth.listen(0,'127.0.0.1');await once(auth,'listening');
const httpMetrics=[];
function fetchFixture(path,gzip=false){
 return new Promise((resolve,reject)=>{
  const r=http.request({host:'127.0.0.1',port:auth.address().port,path,method:path.includes('/token?')?'POST':'GET',
   agent:false,headers:{'Accept-Encoding':gzip?'gzip':'identity'}},res=>{
    const body=[],socket=res.socket;
    res.on('data',b=>body.push(b));res.on('end',()=>{
     try{
      assert.equal(res.statusCode,200);
      const wire=Buffer.concat(body),json=gzip?gunzipSync(wire):wire;
      httpMetrics.push({label:path,encoding:gzip?'gzip':'identity',bodyBytes:json.length,wireBytes:socket.bytesRead});
      resolve(JSON.parse(json));
     }catch(e){reject(e);}
    });
  });r.on('error',reject);r.end();
 });
}
const keys=keyring({issuer,clock:()=>now,fetchKeys:url=>{
 assert.equal(url,issuer+'/.well-known/jwks.json');
 return fetchFixture('/auth/v1/.well-known/jwks.json');
}});
const sessions=gameSessions({keys,checkVip:async id=>{assert.equal(id,uid);hits.vip++;return vip;}});
const wss=new WebSocketServer({host:'127.0.0.1',port:0,maxPayload:12000});
await once(wss,'listening');
wss.on('connection',s=>{
 s.on('close',()=>sessions.detach(s));
 s.on('message',async b=>{
  try{
   const p=JSON.parse(b);
   if(p.op==='bind')await sessions.bind(s,p.token);
   else if(p.op==='renew')await sessions.rebind(s,p.token);
   else if(p.op==='rematch')await sessions.authorize(s,p.mode);
   else throw Error('UNSUPPORTED');
   s.send(JSON.stringify({ok:true}));
  }catch(e){s.send(JSON.stringify({ok:false,code:e.message}));}
 });
});
const ws=new WebSocket('ws://127.0.0.1:'+wss.address().port);
const rpc=async p=>{const got=once(ws,'message');ws.send(JSON.stringify(p));return JSON.parse(await got.then(r=>r[0]));};
const measurements=[];
try {
 await once(ws,'open');
 const initial=await fetchFixture('/auth/v1/token?grant_type=pkce');
 assert.deepEqual(await rpc({op:'bind',token:initial.access_token}),{ok:true});
 for(let i=0;i<500;i++){
  const t=performance.now();assert.deepEqual(await rpc({op:'rematch',mode:'free'}),{ok:true});measurements.push(performance.now()-t);
 }
 assert.deepEqual(await rpc({op:'rematch',mode:'vip'}),{ok:true});
 vip=false;
 assert.deepEqual(await rpc({op:'rematch',mode:'vip'}),{ok:false,code:'VIP_DENIED'});
 assert.deepEqual(await rpc({op:'rematch',mode:'admin'}),{ok:false,code:'MODE'});
 assert.deepEqual(hits,{keys:1,refresh:0,login:1,user:0,vip:2});
 now+=3590000;
 let next;
 const renew=refreshOwner({clock:()=>now,renew:async()=>{next=await fetchFixture('/auth/v1/token?grant_type=refresh_token',true);}});
 assert.equal(await renew({active:false,expiresAtMs:epoch+3600000}),false);
 await Promise.all(Array.from({length:24},()=>renew({active:true,expiresAtMs:epoch+3600000})));
 assert.equal(hits.refresh,1);
 assert.equal(await renew({active:true,expiresAtMs:epoch+3600000}),false);
 now+=10001;assert.equal((await rpc({op:'rematch',mode:'free'})).ok,false);
 assert.deepEqual(await rpc({op:'renew',token:next.access_token}),{ok:true});
 assert.deepEqual(await rpc({op:'rematch',mode:'free'}),{ok:true});
 assert.equal(hits.keys,2); assert.equal(hits.user,0);
 const gameRouteHits={...hits};
 await fetchFixture('/auth/v1/user');
 await fetchFixture('/auth/v1/token?grant_type=refresh_token');
 measurements.sort((a,b)=>a-b);
 console.log(JSON.stringify({scope:'synthetic GoTrue-like HTTP/1.1 fixture with real ES256 and local plain WebSocket, not Supabase/Google',
   rematches:500,allBeforeExpiry:true,p95Ms:measurements[474],gameRouteHits,refreshCallers:24,
   httpMetrics},null,2));
} finally {
 ws.terminate();for(const conn of wss.clients)conn.terminate();
 await Promise.all([new Promise(r=>wss.close(r)),new Promise(r=>auth.close(r))]);
}
