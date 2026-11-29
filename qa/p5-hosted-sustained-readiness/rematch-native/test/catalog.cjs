'use strict';
// Local-only projection of the pinned QA DDL. No production/hosted renderer.
const fs=require('node:fs');
const path=require('node:path');
function render(input,action){
 if(input.db!=='lucky_catalog_qa')throw Error('loopback only');
 const base=path.resolve(process.env.LUCKY_REHEARSAL_CATALOG);
 const {role,sql}=require(path.join(base,'render-catalog.cjs')).render(input,action);
 if(action!=='prepare')return {role,sql};
 let text=sql;
 function replace(a,b){
  if(text.split(a).length!==2)throw Error('catalog source drift');
  text=text.replace(a,b);
 }
 // Renew the exact same roster only after all prior games for those members
 // are no longer playing, under the original marker lock and total-room cap.
 replace('members text[] NOT NULL);','members text[] NOT NULL, retired boolean NOT NULL DEFAULT false);');
 replace('  RETURN NEW;\n END IF;\n PERFORM 1 FROM lg_p5p_scope.marker',
  "  IF OLD.status <> 'playing' AND NEW.status <> OLD.status THEN RAISE EXCEPTION 'REHEARSAL_TERMINAL_IMMUTABLE'; END IF;\n  IF NEW.status IN ('finished','closed') THEN UPDATE lg_p5p_scope.rooms SET retired=true WHERE room=NEW.room_id; END IF;\n  RETURN NEW;\n END IF;\n PERFORM 1 FROM lg_p5p_scope.marker");
 replace('SELECT 1 FROM lg_p5p_scope.rooms r WHERE r.members&&v_members',
  'SELECT 1 FROM lg_p5p_scope.rooms r WHERE NOT r.retired AND r.members&&v_members');
 replace('REVOKE SELECT,INSERT ON lg_p5p_game.score_events FROM '+role+';',
  "CREATE POLICY qa_scoped_awards ON lg_p5p_game.score_events AS RESTRICTIVE TO "+role+
  " USING(lg_p5p_scope.live() AND lg_p5p_scope.is_member(game_id,uid)) WITH CHECK(lg_p5p_scope.write_window() AND mode='free' AND lg_p5p_scope.is_member(game_id,uid) AND ((kind='win' AND points=10 AND event_id=game_id::text||':win') OR (kind='lucky_box' AND points IN (10,50,100,500,1000) AND event_id=game_id::text||':lucky')));"+
  "\n-- Score rows are temporary simulated ledger only; use the original scoped drop even on failure.");
 replace(" AND event_type='roll' AND award_events='[]'::jsonb);",
  " AND event_type IN ('roll','timeout') AND jsonb_typeof(award_events)='array' AND jsonb_array_length(award_events)<=2);");
 if(process.env.LUCKY_REHEARSAL_MODE==='natural'){
  replace('NEW.revision NOT BETWEEN 0 AND 4','NEW.revision NOT BETWEEN 0 AND 160');
  replace('AND revision BETWEEN 1 AND 4','AND revision BETWEEN 1 AND 160');
 }
 if(process.env.LUCKY_REHEARSAL_MODE==='staggered'){
  // The marker remains a 25-CONCURRENT-room contract. The original slot
  // fence now counts at most 50 total room IDs for this single local run.
  replace('slot BETWEEN 1 AND 25','slot BETWEEN 1 AND 50');
  replace(' SELECT n INTO idx FROM generate_series(1,25) g(n)',
   " IF (SELECT count(*) FROM lg_p5p_scope.rooms WHERE NOT retired)>=25 THEN RAISE EXCEPTION 'REHEARSAL_ACTIVE_LIMIT'; END IF;\n SELECT n INTO idx FROM generate_series(1,50) g(n)");
 }
 return {role,sql:text};
}
module.exports={render};
