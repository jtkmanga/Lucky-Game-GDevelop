import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.LUCKY_PLAYWRIGHT||'playwright-core');
const bytes=await readFile(process.env.LUCKY_SDK_UMD||new URL('./sdk.umd.js',import.meta.url));
const sha=createHash('sha256').update(bytes).digest('hex');
assert.equal(sha,'d214ec64e0f146157fa06452d9698180c838ffc24ba9b3760a90dd34d9e8ef53');
assert.ok(!process.env.RAILWAY_ENVIRONMENT_ID);
const start=new Date('2026-12-01T12:00:00.000Z').valueOf();
const uid='00000000-0000-4000-8000-000000000001';
const user={id:uid,aud:'authenticated',role:'authenticated',email:'sdk-fixture@example.invalid',
 app_metadata:{provider:'google'},user_metadata:{name:'ผู้เล่นทดสอบ SDK'}};
const token='synthetic.'+Buffer.from(JSON.stringify({sub:uid,exp:start/1000+3600})).toString('base64url')+'.fixture';
const seed={access_token:token,refresh_token:'fixture-refresh-initial',expires_in:3600,expires_at:start/1000+3600,token_type:'bearer',user};
const counts={refresh:0,user:0,refreshBodyBytes:0};
const server=createServer((q,r)=>{
 const u=new URL(q.url,'http://127.0.0.1');
 if(u.pathname==='/sdk.js'){r.writeHead(200,{'Content-Type':'text/javascript'}).end(bytes);return;}
 if(u.pathname==='/auth/v1/token'&&u.searchParams.get('grant_type')==='refresh_token'&&q.method==='POST'){
   q.resume();counts.refresh++;
   const body=JSON.stringify({access_token:token,refresh_token:randomBytes(18).toString('base64url'),expires_in:3600,token_type:'bearer',user});
   counts.refreshBodyBytes+=Buffer.byteLength(body);r.writeHead(200,{'Content-Type':'application/json'}).end(body);return;
 }
 if(u.pathname==='/auth/v1/user'){counts.user++;r.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(user));return;}
 if(u.pathname==='/seed'){r.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html>');return;}
 if(u.pathname==='/test'){r.writeHead(200,{'Content-Type':'text/html'}).end(`<!doctype html><script src="/sdk.js"></script><script>
 window.client=supabase.createClient(location.origin,'fixture-public-key');
 window.events=[];
 client.auth.onAuthStateChange(event=>events.push(event));
 </script>`);return;}
 r.writeHead(404).end();
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({executablePath:process.env.LUCKY_CHROMIUM,
 args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking']});
try {
 const ctx=await browser.newContext();
 await ctx.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
 const a=await ctx.newPage();
 await a.clock.install({time:new Date(start)});
 await a.goto(origin+'/seed');await a.evaluate(s=>localStorage.setItem('sb-127-auth-token',JSON.stringify(s)),seed);
 await a.goto(origin+'/test');
 assert.equal(await a.evaluate(async()=>Boolean((await client.auth.getSession()).data.session)),true);
 const b=await ctx.newPage();await b.goto(origin+'/test');
 assert.equal(await b.evaluate(async()=>Boolean((await client.auth.getSession()).data.session)),true);
 const states=await Promise.all([a,b].map(p=>p.evaluate(()=>({visible:document.visibilityState,locks:Boolean(navigator.locks)}))));
 const before=counts.refresh;
 for(let i=0;i<12;i++)assert.equal(await a.evaluate(async()=>Boolean((await client.auth.getSession()).data.session)),true);
 assert.equal(counts.refresh,before);
 async function observed(n){for(let i=0;i<60&&counts.refresh<n;i++)await wait(20);assert.equal(counts.refresh,n);}
 await a.clock.fastForward(59*60000);
 await observed(1); // no getSession() call here: driven by the SDK timer
 const beforeExpiry=counts.refresh;
 await a.clock.fastForward(3600000);
 await observed(2);
 const afterTwo=counts.refresh;
 // App can stop timer on both owning clients; explicit session access still renews.
 await Promise.all([a,b].map(p=>p.evaluate(async()=>client.auth.stopAutoRefresh())));
 await a.clock.fastForward(3600000);
 await wait(80);
 assert.equal(counts.refresh,afterTwo);
 await Promise.all([a,b].map(p=>p.evaluate(async()=>Boolean((await client.auth.getSession()).data.session))));
 await observed(3);
 console.log(JSON.stringify({sha,sdk:'2.48.1',tabs:states,validGetSessionCalls:12,networkRefreshForValidGetSession:before,
  firstRotationAfter59m:beforeExpiry,secondRotationAfterAnother60m:afterTwo,whileSchedulersStopped:afterTwo,afterExplicitNearExpiryRead:counts.refresh,providerCalls:0,fixtureHttp:counts},null,2));
}finally{await browser.close();await new Promise(r=>server.close(r));}
