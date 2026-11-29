'use strict';
// Read only aggregate values from the exact QA scope in a single MVCC snapshot.
// Pooler or cloud credentials are not part of this local prototype.
const SQL=`WITH marker AS (
 SELECT run_id FROM lg_p5p_scope.marker WHERE singleton AND run_id=$1::uuid
), r AS (
 SELECT count(*) FILTER (WHERE status='playing')::int rooms,
        count(*)::int "roomsCreated",coalesce(sum(revision),0)::int "revisionSum"
 FROM lg_p5p_game.rooms
), t AS (SELECT count(*)::int receipts FROM lg_p5p_game.turn_receipts)
SELECT r.*, t.* FROM r,t,marker`;
function boundProbe(client,run){
 if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(run??'')||
    typeof client?.query!=='function')throw Error('invalid QA readback scope');
 return async()=>{
  const {rows}=await client.query(SQL,[run]);
  if(rows.length!==1)throw Error('QA readback scope mismatch');
  return rows[0];
 };
}
module.exports={boundProbe,SQL};
