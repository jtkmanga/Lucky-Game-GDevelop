'use strict';
// Called only by the disposable native fixture. No external connection option.
const assert=require('node:assert/strict');

async function measureBatchPlan({pool,Rules,baseline,opt,uuid,names}){
 const roomCount=320, receiptCount=48;
 const identity=(room,seat)=>uuid(20000+room*4+seat);
 const at=(i)=>uuid(5000+i);
 const before=Rules.create(names,'free',()=>0,1),after=structuredClone(before);
 after.players[0].pos=11;
 const outcome=Rules.turn(after,1,()=>0);assert.equal(outcome.reward,10);
 // Synthetic read dataset. Native fenced transitions are checked separately by
 // the two-room functional fixture; these preloaded rows measure the query only.
 const rooms=Array.from({length:roomCount},(_,i)=>({
  room:at(i),seats:Array.from({length:4},(_,seat)=>({uid:identity(i,seat),name:names[seat]})),
  gift:i%3!==0
 }));
 await pool.query(`INSERT INTO lg_p5p_game.rooms(room_id,mode,seats,game_state,deadline_ms,status,lease_owner,lease_epoch,lease_until,revision)
  SELECT room,'free',seats,CASE WHEN gift THEN $2::jsonb ELSE $3::jsonb END,
   $4,'playing',$5,1,clock_timestamp()+interval '20 seconds',48
  FROM jsonb_to_recordset($1::jsonb) AS f(room uuid,seats jsonb,gift boolean)`,
 [JSON.stringify(rooms),JSON.stringify(after),JSON.stringify(before),Date.now()+20000,uuid(150)]);
 await pool.query(`INSERT INTO lg_p5p_game.turn_receipts(room_id,revision,previous_revision,lease_epoch,event_type,actor_index,roll,outcome,game_state,award_events)
   SELECT room,n,n-1,1,CASE WHEN gift AND n=33 THEN 'roll' ELSE 'timeout' END,
    CASE WHEN gift AND n=33 THEN 0 ELSE ((n-1)%4)::int END,
    CASE WHEN gift AND n=33 THEN 1 END,
    CASE WHEN gift AND n=33 THEN $2::jsonb ELSE '{}'::jsonb END,
    CASE WHEN gift AND n>=33 THEN $3::jsonb ELSE $4::jsonb END,
    CASE WHEN gift AND n=33 THEN jsonb_build_array(jsonb_build_object(
      'eventId',room::text||':lucky','uid',seats->0->>'uid','mode','free','kind','lucky_box','points',10))
     ELSE '[]'::jsonb END
   FROM jsonb_to_recordset($1::jsonb) AS f(room uuid,seats jsonb,gift boolean)
   CROSS JOIN generate_series(1,48) n`,[JSON.stringify(rooms),JSON.stringify(outcome),JSON.stringify(after),JSON.stringify(before)]);
 const read=fn=>{
  let plan;
  const feed=fn({async query(sql,args){
   const r=await pool.query('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) '+sql,args);
   plan=r.rows[0]['QUERY PLAN'][0];
   return pool.query(sql,args);
  }},{recover:true});
  return async entries=>{
   const rows=await feed.batch(entries);
   const historical=[];
   const walk=n=>{
    if(n.Alias==='h'&&n['Relation Name']==='turn_receipts')historical.push(n);
    for(const inner of n.Plans??[])walk(inner);
   };
   walk(plan.Plan);
   assert.equal(historical.length,1);
   const node=historical[0];
   return {rows,stats:{loops:node['Actual Loops'],filteredPerLoop:node['Rows Removed by Filter']??0,
    returnedPerLoop:node['Actual Rows'],historyBuffers:(node['Shared Hit Blocks']??0)+(node['Shared Read Blocks']??0),
    totalBuffers:(plan.Plan['Shared Hit Blocks']??0)+(plan.Plan['Shared Read Blocks']??0),
    executionMs:plan['Execution Time'],scan:node['Node Type']}};
  };
 };
 const a=read(baseline),b=read(opt),out={datasetRooms:roomCount,fixtureReceipts:roomCount*receiptCount,observers:64,cases:{}};
 let pair=0;
 const normalize=rows=>rows.toSorted((x,y)=>x.subscriber_uid.localeCompare(y.subscriber_uid));
 // In an already-used snapshot the cursor is >= first award (revision 33).
 // Pre-box rooms have never awarded it; at a genuine gap only the chosen
 // reward room is eligible. Include the same observer UID only once.
 for(const pack of [true,false]){
  const topology=pack?'packed16x4':'spread64x1';
  for(const kind of ['contiguous','preBoxGap','postBoxGap','mixedTrueGap']){
   const pre=kind==='preBoxGap',post=kind==='postBoxGap',mixed=kind==='mixedTrueGap';
   const base=Array.from({length:64},(_,i)=>{
    const group=pack?Math.floor(i/4):i,seat=pack?i%4:0;
    const room=mixed&&group===0?1:3*(group+1)+(pre?0:1);
    const since=kind==='contiguous'?'47':post?'33':mixed&&group!==0?'33':'0';
    return {roomId:at(room),uid:identity(room,seat),since,eligible:!post&&(!mixed||group===0)};
   });
   const gated=base.map(({eligible,...x})=>({...x,since:eligible?x.since:null}));
   let runA,runB;
   if(pair++%2===0){runA=await a(base);runB=await b(gated);}
   else {runB=await b(gated);runA=await a(base);}
   assert.equal(runA.rows.length,64);assert.equal(runB.rows.length,64);
   assert.deepEqual(normalize(runA.rows),normalize(runB.rows));
   assert.equal(runB.rows.filter(x=>x.lucky_notice).length,mixed?1:0);
   assert.equal(runB.stats.loops,mixed?(pack?4:1):0);
   out.cases[topology+'/'+kind]={baseline:runA.stats,gated:runB.stats,notices:mixed?1:0};
  }
 }
 return out;
}
module.exports={measureBatchPlan};
