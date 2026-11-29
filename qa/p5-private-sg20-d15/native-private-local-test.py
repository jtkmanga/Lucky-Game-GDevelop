#!/usr/bin/env python3
"""QA wrapper for a native private candidate that has already been built."""
from pathlib import Path
import sys
root=Path(sys.argv[1]).resolve()
if sys.argv[2:]!=["--disposable-loopback"] or not (root/"railway-runtime/compiled-run.json").exists():
    raise SystemExit("requires projected disposable private build")
base=root/"qa/p5-queue-int-d15"
def change(s,a,b):
    if s.count(a)!=1: raise ValueError("fixture changed: "+a[:70])
    return s.replace(a,b)
p=base/"preload.cjs"
s=p.read_text()
s=change(s,"const listen=http.Server.prototype.listen;", """const root=path.resolve(base,'../..');
const {tickets}=require(path.join(root,'private-qa-contract.cjs'));
const spec=JSON.parse(process.env.LUCKY_QA_STARTUP_PLAN||'null');
const side=process.env.LUCKY_QA_RUNTIME_SIDE;
const m={...spec,role:db.username,environment:'155601be-0000-4000-8000-000000000001',armedAt:spec.intake-20000};
require(path.join(root,'private-runtime-context.cjs'))
 .arm({m,side,auth:tickets(m,process.env.LUCKY_QA_RUNTIME_KEY),dsn:db.toString()});
const listen=http.Server.prototype.listen;""")
s=change(s,"host!=='0.0.0.0'","host!=='::'")
p.write_text(s)
p=base/"sync.test.cjs"
s=p.read_text()
s=change(s," async function worker(bootPlan=startup,expectDeny=false){"," async function worker(bootPlan=startup,expectDeny=false,side='a'){")
s=change(s,"LUCKY_QA_STARTUP_PLAN:JSON.stringify(bootPlan),","LUCKY_QA_RUNTIME_KEY:runnerKey,LUCKY_QA_RUNTIME_SIDE:side,LUCKY_QA_STARTUP_PLAN:JSON.stringify(bootPlan),")
s=change(s," let deniedBoots=0;"," const runnerKey=randomBytes(32).toString('hex');let deniedBoots=0;")
s=change(s,"const a=await worker(),b=await worker();","const a=await worker(),b=await worker(startup,false,'b');")
s=change(s,"return {a,b,pool,connect,worker,deniedBoots};","return {a,b,pool,connect,worker,deniedBoots,runnerKey};")
s=change(s,"{a,b,pool,connect,deniedBoots}=await fixture","{a,b,pool,connect,deniedBoots,runnerKey}=await fixture")
a=s.index(" const ramp=makeRamp([a,b]")
# Earlier paced test has the same anchor; find the native cutoff variant.
a=s.index(" const ramp=makeRamp([a,b]",s.index("test('shared cutoff across"))
s=s[:a]+""" // An unsigned raw WebSocket request must not reserve an admitted slot.
 for(const w of [a,b]){
  const res=await fetch('http://127.0.0.1:'+w.port+'/');
  assert.equal(res.status,404);
  const rogue=new WebSocket('ws://127.0.0.1:'+w.port+'/ws',{handshakeTimeout:1000});
  const refused=await new Promise((res,rej)=>{
   rogue.once('error',()=>res(true));
   rogue.once('open',()=>{rogue.terminate();rej(Error('unsigned socket upgraded'));});
  });
  assert.equal(refused,true);
 }
 const runtime=path.resolve(__dirname,'../../railway-runtime');
 const {tickets}=require(path.join(runtime,'private-qa-contract.cjs'));
 const {runTwenty}=require(path.join(runtime,'private-runner.cjs'));
 const m={run,ref,roster:ids,intake:marker.intake_stop.getTime(),expiry:marker.expiry.getTime(),
  armedAt:marker.intake_stop.getTime()-20000,environment:'155601be-0000-4000-8000-000000000001',
  urls:[a,b].map(x=>'ws://127.0.0.1:'+x.port+'/ws')};
 const rpt=await runTwenty(m,tickets(m,runnerKey));
 assert.deepEqual([rpt.attempts,rpt.rooms,rpt.frames],[20,5,80]);
 const proof=(await owner.query(`SELECT count(*)::int AS receipts,
   count(DISTINCT room_id)::int AS rooms FROM lg_p5p_game.turn_receipts`)).rows[0];
 assert.deepEqual(proof,{receipts:20,rooms:5});
 assert.equal((await owner.query('SELECT count(*)::int AS n FROM lg_p5p_game.score_events')).rows[0].n,0);
 await within(Promise.all([a.finished,b.finished]),10000,'private listeners did not stop');
 assert.equal((await owner.query("SELECT status FROM game.rooms")).rows[0].status,'legacy-sentinel');
 t.diagnostic('PRIVATE_BUNDLE_RESULT '+JSON.stringify({...rpt,receipts:proof.receipts,
  startupProofs,deniedBoots,unsignedDenied:2,missingPublicPages:2,workersExited:2,legacyPreserved:true}));
});
"""
p.write_text(s)
