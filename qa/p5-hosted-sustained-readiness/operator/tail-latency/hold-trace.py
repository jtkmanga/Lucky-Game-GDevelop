"""Offline, bounded scheduler diagnostics; no query text, IDs or authority changes."""
from pathlib import Path
import sys
root=Path(sys.argv[1])
p=root/'backend/supabase/priority-pool.cjs';s=p.read_text()
def e(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b)
e("'use strict';","""'use strict';
const {performance}=require('node:perf_hooks');
const {AsyncLocalStorage}=require('node:async_hooks');
const operation=new AsyncLocalStorage();
function category(v){
 const sql=typeof v==='string'?v:'';
 if(sql.includes('q.delivered'))return 'observer_feed';
 if(sql.includes('owner_pulse'))return 'owner_pulse_or_offer';
 if(sql.includes('lg_p5p_scope')||sql.includes('locked periods'))return 'guarded_query';
 if(sql.includes('lg_p5p_game.players'))return 'profile';
 if(sql.includes('lg_p5p_queue.'))return 'matchmaking';
 if(sql.includes('lg_p5p_relay.'))return 'relay';
 if(sql.includes('lg_p5p_game.rooms'))return 'room';
 return 'other_query';
}""")
e(" const turn=[],general=[];",""" const turn=[],general=[],holders=new Set(),recent=[];
 let logged=0;
 const ms=x=>Math.round(x*10)/10;
 const inspect=(j,t)=>({kind:j.kind,lane:j.lane,queuedMs:ms((j.dispatched??t)-j.enqueued),
  acquireMs:j.dispatched===undefined?null:ms((j.acquired??t)-j.dispatched),
  holdMs:j.acquired===undefined?null:ms(t-j.acquired)});""")
e("   active++;stats.maxActive","   job.dispatched=performance.now();holders.add(job);\n   active++;stats.maxActive")
e("    const free=()=>{active--;dispatch();};","    const free=()=>{holders.delete(job);recent.push(inspect(job,performance.now()));if(recent.length>12)recent.shift();active--;dispatch();};")
e("    let released=false;","    job.acquired=performance.now();\n    let released=false;")
e(" function acquire(high){"," function acquire(high,kind){")
e("   const q=high?turn:general,job={done:false,finish(e,c){","   const q=high?turn:general,job={kind,lane:high?'turn':'general',enqueued:performance.now(),done:false,finish(e,c){")
e("    stats.expired++;job.finish", """    if(logged++<4){
     const t=performance.now();
     console.error('QA hold sample',JSON.stringify({waiting:inspect(job,t),holders:[...holders].map(j=>inspect(j,t)),
      queues:{turn:turn.length,general:general.length},recent}));
    }
    stats.expired++;job.finish""")
e("const adapter=high=>({connect:()=>acquire(high),async query(...args){\n  const client=await acquire(high);","const adapter=high=>({connect:()=>acquire(high,operation.getStore()??(high?'turn_transaction':'general_transaction')),async query(...args){\n  const client=await acquire(high,operation.getStore()??category(args[0]));")
e("module.exports={makePriorityPool};","module.exports={makePriorityPool,joinOperation:(label,task)=>operation.run(label,task)};")
p.write_text(s)
p=root/'backend/railway/secure-server.cjs';s=p.read_text()
e("async function joinDbStage(stage,task){\n try{return await task();}","async function joinDbStage(stage,task){\n try{return await require('../supabase/priority-pool.cjs').joinOperation(stage,task);}")
p.write_text(s)
