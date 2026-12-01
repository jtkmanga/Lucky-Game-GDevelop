"""Capture holders when the outer read-only join deadline wins the race."""
from pathlib import Path
import sys
root=Path(sys.argv[1]);p=root/'backend/supabase/priority-pool.cjs';s=p.read_text()
tip=" const ms=x=>Math.round(x*10)/10;"
assert s.count(tip)==1
s=s.replace(tip,tip+"""
 function outer(start,state,batch){
  if(logged++>=4)return;
  const t=performance.now();
  console.error('QA hold sample',JSON.stringify({outer:'resumable_uid',stage:state,batch,outerMs:ms(t-start),
   holders:[...holders].map(j=>inspect(j,t)),pendingResumable:general.filter(j=>j.kind==='resumable_uid').map(j=>inspect(j,t)).slice(0,4),
   queues:{turn:turn.length,general:general.length},recent}));
 }""")
s=s.replace("return {general:adapter(false),turn:adapter(true),stats:","return {general:adapter(false),turn:adapter(true),outer,stats:")
p.write_text(s)
p=root/'backend/supabase/game-store.cjs';s=p.read_text()
a=" const resumable=makeResumeLookup(pool);"
assert s.count(a)==1
p.write_text(s.replace(a," const resumable=makeResumeLookup(pool,lanes.outer);"))
p=root/'backend/supabase/resume-lookup.cjs';s=p.read_text()
s=s.replace('function makeResumeLookup(pool){','function makeResumeLookup(pool,onTimeout=()=>{}){')
s=s.replace('for(const j of items)pending.delete(j.uid);','for(const j of items){pending.delete(j.uid);j.batch=items.length;}')
a="job.timer=setTimeout(()=>job.finish(Object.assign(Error('roster lookup deadline'),{code:'ROSTER_DEADLINE'})),1200);"
assert s.count(a)==1
p.write_text(s.replace(a,"""job.timer=setTimeout(()=>{
    try{onTimeout(job.start,job.batch?'awaiting_batch_query':'awaiting_batch_dispatch',job.batch??0);}
    finally{job.finish(Object.assign(Error('roster lookup deadline'),{code:'ROSTER_DEADLINE'}));}
   },1200);"""))
