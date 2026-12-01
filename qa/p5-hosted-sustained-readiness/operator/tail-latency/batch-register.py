"""Coalesce verified queue registrations per worker; don't hold a pool slot waiting on the global lock."""
from pathlib import Path
import sys
b=Path(sys.argv[1])/'backend/railway'
p=b/'shared-free-queue.cjs';s=p.read_text()
start=s.index('  async register(uid,kind,generation){');end=s.index('  async cancel(uid,generation){',start)
new="""  register(uid,kind,generation){
   uid=id(uid);kind=mode(kind);generation=id(generation);
   return new Promise((resolve,reject)=>{
    const q={uid,kind,generation,resolve,reject};
    if(pendingReg.length>=64)return resolve({deferred:true});
    pendingReg.push(q);scheduleReg();
   });
  },
"""
s=s[:start]+new+s[end:]
a=""" owner=id(owner);
 return {"""
assert s.count(a)==1
s=s.replace(a,""" owner=id(owner);
 const pendingReg=[];
 let regTimer=null,regBusy=false;
 function scheduleReg(){
  if(regTimer||regBusy||!pendingReg.length)return;
  regTimer=setTimeout(flushReg,6);
 }
 async function flushReg(){
  regTimer=null;regBusy=true;
  const group=[],uids=new Set();
  // Preserve the original order. A second intent for the same UID cannot
  // enter the same data-modifying CTE or jump ahead of its prior intent.
  while(group.length<16&&pendingReg.length&&!uids.has(pendingReg[0].uid)){
   const q=pendingReg.shift();uids.add(q.uid);group.push(q);
  }
  try{
   const result=await withTx(pool,async c=>{
    if(!await tryLock(c))return null; // roll back to local scheduling with no DB writes.
    const query=await c.query(`WITH input AS MATERIALIZED (
      SELECT uid, generation, ord FROM unnest($1::uuid[],$2::uuid[]) WITH ORDINALITY AS i(uid,generation,ord)
    ), prior AS MATERIALIZED (
      SELECT i.uid,(count(r.room_id))::int AS n,(array_agg(r.room_id) FILTER(WHERE r.room_id IS NOT NULL))[1] AS room_id
      FROM input i LEFT JOIN LATERAL (
        SELECT room_id FROM lg_p5p_game.rooms WHERE status='playing'
          AND seats @> jsonb_build_array(jsonb_build_object('uid',i.uid::text)) LIMIT 2
      ) r ON true GROUP BY i.uid
    ), clear_stale_seat AS (
      DELETE FROM lg_p5p_queue.seats s USING prior p WHERE s.uid=p.uid AND p.n=0
    ), queue_keep AS (
      UPDATE lg_p5p_queue.waiting w SET generation=i.generation,expires_at=statement_timestamp()+interval '30 seconds'
      FROM input i JOIN prior p USING(uid)
      WHERE w.uid=i.uid AND w.mode='free' AND w.expires_at>statement_timestamp() AND p.n=0
      RETURNING w.uid
    ), queue_upsert AS (
      INSERT INTO lg_p5p_queue.waiting(uid,mode,generation,expires_at)
      SELECT i.uid,'free',i.generation,statement_timestamp()+interval '30 seconds'
      FROM input i JOIN prior p USING(uid)
      WHERE p.n=0 AND NOT EXISTS(SELECT 1 FROM queue_keep k WHERE k.uid=i.uid)
      ORDER BY i.ord
      ON CONFLICT(uid) DO UPDATE SET mode=excluded.mode,generation=excluded.generation,
        expires_at=excluded.expires_at,position=DEFAULT
      RETURNING uid
    )
    SELECT i.uid,p.n AS prior_count,p.room_id,
      (EXISTS(SELECT 1 FROM queue_keep k WHERE k.uid=i.uid) OR
       EXISTS(SELECT 1 FROM queue_upsert u WHERE u.uid=i.uid)) AS queued
    FROM input i JOIN prior p USING(uid) ORDER BY i.ord`,[group.map(x=>x.uid),group.map(x=>x.generation)]);
    if(query.rows.length!==group.length)throw Error('incomplete registration batch');
    return query.rows.map((row,i)=>{
      if(row.uid!==group[i].uid||row.prior_count>1)throw Error('multiple or unknown active rooms; reconcile');
      if(row.prior_count===1)return {state:'assigned',roomId:row.room_id};
      if(!row.queued)throw Error('registration not confirmed');
      return {state:'waiting'};
    });
   },probe,'register_checkout');
   const metrics=globalThis.luckyDeltaMetrics;
   if(metrics){metrics.registerBatches=(metrics.registerBatches??0)+1;
    metrics.registerApplied=(metrics.registerApplied??0)+(result?group.length:0);
    metrics.registerDeferred=(metrics.registerDeferred??0)+(result?0:group.length);}
   for(let i=0;i<group.length;i++)group[i].resolve(result?result[i]:{deferred:true});
  }catch(error){for(const q of group)q.reject(error);}
  finally{regBusy=false;scheduleReg();}
 }
 return {""")
p.write_text(s)
p=b/'secure-server.cjs';s=p.read_text()
a="  if(r.state==='assigned')e.assignedRoom=r.roomId;else e.registered=true;"
assert s.count(a)==1
s=s.replace(a,"  if(r.deferred)return;\n"+a)
a="""   let promotions=0;
   for(const e of batch){
    if(promotions>=8)break;
    if(!e.registered&&!e.assignedRoom&&!e.cancelling){
     await admitWaiter(e);
     if(e.attempted)promotions++;
    }
   }"""
assert s.count(a)==1
s=s.replace(a,"""   const promotable=batch.filter(e=>!e.registered&&!e.assignedRoom&&!e.cancelling).slice(0,8);
   await Promise.allSettled(promotable.map(admitWaiter));""")
p.write_text(s)
