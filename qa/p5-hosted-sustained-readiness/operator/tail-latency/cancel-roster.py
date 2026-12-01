"""Drop abandoned read-only lookup batches before SQL begins; never cancel writes."""
from pathlib import Path
import sys
root=Path(sys.argv[1]);p=root/'backend/supabase/priority-pool.cjs';s=p.read_text()
def e(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b)
e('expired:0,busy:0,turnChecks:0','expired:0,staleReadDropped:0,busy:0,turnChecks:0')
e(' function acquire(high,kind){',' function acquire(high,kind,signal){')
e("  if(closed)return Promise.reject(error('POOL_CLOSED'));","""  if(signal?.aborted){stats.staleReadDropped++;return Promise.reject(error('POOL_READ_ABORTED'));}
  if(closed)return Promise.reject(error('POOL_CLOSED'));""")
e('if(job.done)return;job.done=true;clearTimeout(timer);if(e)reject(e);else resolve(c);','if(job.done)return;job.done=true;clearTimeout(timer);signal?.removeEventListener(\'abort\',abort);if(e)reject(e);else resolve(c);')
e('   q.push(job);stats.peakWaiting=',"""   const abort=()=>{
    const pos=q.indexOf(job);if(pos>=0)q.splice(pos,1);
    stats.staleReadDropped++;job.finish(error('POOL_READ_ABORTED'));dispatch();
   };
   signal?.addEventListener('abort',abort,{once:true});
   q.push(job);stats.peakWaiting=""")
e(""" const adapter=high=>({connect:()=>acquire(high,operation.getStore()??(high?'turn_transaction':'general_transaction')),async query(...args){""",
""" const adapter=high=>({connect:()=>acquire(high,operation.getStore()??(high?'turn_transaction':'general_transaction')),
 async queryRead(signal,...args){
  const client=await acquire(high,operation.getStore()??category(args[0]),signal);let fail;
  try{
   if(signal.aborted){stats.staleReadDropped++;throw error('POOL_READ_ABORTED');}
   return await client.query(...args);
  }catch(e){if(e.code!=='POOL_READ_ABORTED')fail=e;throw e;}
  finally{client.release(fail);}
 },
 async query(...args){""")
p.write_text(s)
p=root/'backend/supabase/resume-lookup.cjs';s=p.read_text()
e("  for(const j of items){pending.delete(j.uid);j.batch=items.length;}","""  const ctl=new AbortController(),cancelIfAbandoned=()=>{
   if(items.every(j=>j.settled))ctl.abort();
  };
  for(const j of items){pending.delete(j.uid);j.batch=items.length;j.cancelIfAbandoned=cancelIfAbandoned;}""")
e("   const answer=await pool.query(SQL,[items.map(j=>j.uid)]);","""   const args=[SQL,[items.map(j=>j.uid)]];
   const answer=await (pool.queryRead?pool.queryRead(ctl.signal,...args):pool.query(...args));""")
e("if(e)reject(e);else resolve(room);","if(e)reject(e);else resolve(room);\n    job.cancelIfAbandoned?.();")
p.write_text(s)
