'use strict';
const {performance}=require('node:perf_hooks');
// Each input is the server-verified UID already used by the single-row query.
const SQL=`SELECT input.uid,
 (SELECT r.room_id FROM lg_p5p_game.rooms r WHERE r.status='playing'
  AND r.seats @> jsonb_build_array(jsonb_build_object('uid',input.uid::text))
  ORDER BY r.created_at DESC LIMIT 1) AS room_id
 FROM unnest($1::uuid[]) AS input(uid)`;
function makeResumeLookup(pool){
 const pending=new Map(),leased=new Map();
 let timer=null,busy=false;
 function schedule(){
  if(timer||busy||!pending.size)return;
  timer=setTimeout(flush,8);
 }
 async function flush(){
  timer=null;busy=true;
  const items=[...pending.values()].slice(0,32);
  for(const j of items)pending.delete(j.uid);
  try{
   const answer=await pool.query(SQL,[items.map(j=>j.uid)]);
   const rows=new Map(answer.rows.map(row=>[row.uid,row.room_id]));
   if(answer.rows.length!==items.length||rows.size!==items.length||items.some(j=>!rows.has(j.uid)))
    throw Error('incomplete authoritative roster read');
   for(const j of items)j.finish(null,rows.get(j.uid));
  }catch(e){for(const j of items)j.finish(e);}
  finally{busy=false;schedule();}
 }
 return {find(uid){
  if(typeof uid!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(uid))
   return Promise.reject(Error('invalid verified UID'));
  const known=leased.get(uid);if(known)return known.promise;
  if(leased.size>=96)return Promise.reject(Object.assign(Error('bounded roster queue full'),{code:'ROSTER_QUEUE_BOUND'}));
  const job={uid,start:performance.now(),settled:false};
  job.promise=new Promise((resolve,reject)=>{
   job.finish=(e,room)=>{
    if(job.settled)return;job.settled=true;clearTimeout(job.timer);
    if(leased.get(uid)===job)leased.delete(uid);
    if(pending.get(uid)===job)pending.delete(uid);
    if(e)reject(e);else resolve(room);
   };
   job.timer=setTimeout(()=>job.finish(Object.assign(Error('roster lookup deadline'),{code:'ROSTER_DEADLINE'})),1200);
  });
  leased.set(uid,job);pending.set(uid,job);schedule();return job.promise;
 }};
}
module.exports={makeResumeLookup,SQL};
