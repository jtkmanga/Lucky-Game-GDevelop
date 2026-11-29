#!/usr/bin/env python3
"""Attach the startup verifier to the disposable direct-grant fixture only."""
from pathlib import Path
import sys
root=Path(sys.argv[1]).resolve()
if sys.argv[2:]!=['--disposable-loopback']:
    raise SystemExit('requires an already projected standalone-writer disposable checkout')
base=root/'qa/p5-queue-int-d15'
def single(s,a,b):
    if s.count(a)!=1: raise ValueError('unexpected fixture source')
    return s.replace(a,b)
gate=Path(__file__).parent/'startup-admission.cjs'
p=base/'preload.cjs'
s=p.read_text()
if not ('an isolated local QA child' in s and 'lg_p5p_' in s):
    raise ValueError('missing loopback and direct-grant projection')
s=single(s,"const listen=http.Server.prototype.listen;", """// Only the disposable fixture may connect without TLS. This gate runs
// in native startup, before the HTTP/WebSocket listener is opened.
const gate=require('./startup-admission.cjs');
const storePath=path.join(base,'../supabase/game-store.cjs');
const storeModule=require(storePath);
const createStore=storeModule.createRailwayStore;
storeModule.createRailwayStore=(...args)=>{
 const store=createStore(...args);
 const baseHealth=store.health.bind(store);
 store.health=async()=>{
  const expected=JSON.parse(process.env.LUCKY_QA_STARTUP_PLAN||'null');
  const {Client}=require(require.resolve('pg',{paths:[base]}));
  const probe=new Client({connectionString:db.toString(),connectionTimeoutMillis:900,statement_timeout:1000});
  const started=Date.now();
  try{
   await probe.connect();
   await gate.proveStartup(probe,expected);
   console.log('SG20_STARTUP_SCOPE_VERIFIED '+(Date.now()-started));
  }finally{await probe.end();}
  await baseHealth();
 };
 return store;
};
const listen=http.Server.prototype.listen;""")
p.write_text(s)
(base/'startup-admission.cjs').write_text(gate.read_text())
p=base/'sync.test.cjs'
s=p.read_text()
s=single(s,'loseAck=false,cutoff=null}={})','loseAck=false,cutoff=null,startup=null}={})')
s=single(s,' async function worker(){',' async function worker(bootPlan=startup,expectDeny=false){')
s=single(s,'LUCKY_QA_INTAKE_STOP:cutoff===null?', 'LUCKY_QA_STARTUP_PLAN:JSON.stringify(bootPlan),LUCKY_QA_INTAKE_STOP:cutoff===null?')
s=single(s,"  const [{port}]=await within(Promise.race","""  if(expectDeny){
   const [code,signal]=await within(end,4000,'denied worker not terminated');
   assert.deepEqual([code,signal],[1,null]);
   assert.equal(messages.some(m=>Number.isInteger(m.port)),false);
   assert.match(log,/SG20_STARTUP_(?:READBACK|PLAN)_REJECTED/);
   return {denied:true};
  }
  const [{port}]=await within(Promise.race""")
# Secure server prints failure code, not Error.message; preserve only safe
# SG20 codes for fixture observer and verify native refusal.
p.write_text(s)
q=base/'preload.cjs'
b=q.read_text().replace("   await gate.proveStartup(probe,expected);","""   try{await gate.proveStartup(probe,expected);}catch(e){e.code=e.message;throw e;}""")
q.write_text(b)
s=p.read_text()
s=single(s," const a=await worker(),b=await worker();assert.notEqual(a.pid,b.pid);\n return {a,b,pool,connect,worker};",""" let deniedBoots=0;
 if(startup){
  const testPlans=[{...startup,run:'00000000-0000-4000-8000-000000009991'}, {...startup,roster:startup.roster.map((x,i)=>i?x:'00000000-0000-4000-8000-000000009992')}];
  for(const wrong of testPlans){assert.equal((await worker(wrong,true)).denied,true);deniedBoots++;}
 }
 const a=await worker(),b=await worker();assert.notEqual(a.pid,b.pid);
 return {a,b,pool,connect,worker,deniedBoots};""")
s=single(s,"20,5,t+interval '6500ms',t+interval '8500ms'","20,5,t+interval '8500ms',t+interval '10500ms'")
s=single(s," const {a,b,pool,connect}=await fixture(t,{size:20,offset,cutoff:marker.intake_stop.getTime()});",""" const {a,b,pool,connect,deniedBoots}=await fixture(t,{size:20,offset,cutoff:marker.intake_stop.getTime(),
  startup:{run,ref,roster:ids,intake:marker.intake_stop.getTime(),expiry:marker.expiry.getTime(),timer:1200}});
 const startupProofs=[a,b].map(w=>Number(w.log().match(/SG20_STARTUP_SCOPE_VERIFIED (\\d+)/)?.[1]));
 assert.ok(startupProofs.every(Number.isSafeInteger));""")
s=single(s,"standaloneWriter:true,markerVerified:true,","startupProofs,deniedBoots,standaloneWriter:true,markerVerified:true,")
p.write_text(s)
