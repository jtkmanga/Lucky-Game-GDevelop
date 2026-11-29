'use strict';
const {rosterDigest,REF,MAX_MS}=require('./staging-free4-preflight.cjs');
const ROLE='lucky_p5_qa_write_lab';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function refusal(code){throw Object.assign(Error(code),{code});}
function writerRoleForBinding(bindingId){
 if(!UUID.test(bindingId??''))refusal('P5_SCOPE_BAD_INPUT');
 return 'lucky_p5_w_'+bindingId.replaceAll('-','');
}
function scopeConfig(input,now=Date.now(),{freshWriter=false}={}){
 const {bindingId,roomId,cutoffMs,roster}=input;
 if(!UUID.test(bindingId??'')||!UUID.test(roomId??'')||bindingId===roomId||
  !Number.isSafeInteger(cutoffMs)||cutoffMs<=now||cutoffMs-now>MAX_MS||
  !Array.isArray(roster)||roster.length!==4||new Set(roster).size!==4||!roster.every(id=>UUID.test(id)))
  refusal('P5_SCOPE_BAD_INPUT');
 const ids=new Set(roster);
 return Object.freeze({bindingId,roomId,cutoffMs,digest:rosterDigest(roster),
  writerRole:freshWriter?writerRoleForBinding(bindingId):ROLE,
  allows(uid,mode,wall=Date.now()){return mode==='free'&&wall<cutoffMs&&ids.has(uid);}
 });
}
async function verifyWriter(pool,scope,now=Date.now()){
 if(now>=scope.cutoffMs)refusal('P5_SCOPE_EXPIRED');
 const a=await pool.query(`SELECT current_user AS role,session_user AS login,
  NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND
     (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)) AS limited,
  NOT EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=current_user) AS standalone,
  NOT has_schema_privilege(current_user,'auth','USAGE') AS no_auth,
  NOT has_schema_privilege(current_user,'game','CREATE') AS no_schema_create,
  NOT has_any_column_privilege(current_user,'game.score_events','SELECT,INSERT,UPDATE,REFERENCES') AND
  NOT has_table_privilege(current_user,'game.score_events','DELETE,TRUNCATE,TRIGGER') AS no_scores,
  NOT has_any_column_privilege(current_user,'game.players','INSERT,UPDATE,REFERENCES') AND
  NOT has_table_privilege(current_user,'game.players','DELETE,TRUNCATE,TRIGGER') AS no_profile_writes,
  NOT has_any_column_privilege(current_user,'game.orders','SELECT,INSERT,UPDATE,REFERENCES') AND
  NOT has_table_privilege(current_user,'game.orders','DELETE,TRUNCATE,TRIGGER') AS no_orders`);
 const i=a.rows[0];
 if(!i||i.login!==scope.writerRole||i.role!==scope.writerRole||
 ['limited','standalone','no_auth','no_schema_create','no_scores','no_profile_writes','no_orders'].some(k=>i[k]!==true))
  refusal('P5_SCOPE_ROLE_DRIFT');
 const m=await pool.query(`SELECT project_ref,room_id,binding_id,roster_hash,roster,cutoff_ms::text,
  floor(extract(epoch FROM clock_timestamp())*1000)::bigint::text AS db_now
  FROM qa_p5_scope.binding LIMIT 2`);
 const b=m.rows[0];
 if(m.rowCount!==1||b.project_ref!==REF||b.room_id!==scope.roomId||b.binding_id!==scope.bindingId||
  b.roster_hash!==scope.digest||!Array.isArray(b.roster)||b.roster.length!==4||
  new Set(b.roster).size!==4||rosterDigest(b.roster)!==scope.digest||b.cutoff_ms!==String(scope.cutoffMs))
  refusal('P5_SCOPE_MARKER_MISMATCH');
 const dbNow=Number(b.db_now);
 if(!Number.isSafeInteger(dbNow)||Math.abs(dbNow-now)>5000||dbNow>=scope.cutoffMs)refusal('P5_SCOPE_CLOCK');
 const acls=await pool.query(`SELECT count(*)::int AS n FROM pg_class
   WHERE oid IN ('game.players'::regclass,'game.rooms'::regclass,'game.turn_receipts'::regclass,
    'qa_durable_match.waiting'::regclass,'qa_durable_match.seats'::regclass,
    'qa_roll_relay.connections'::regclass,'qa_roll_relay.commands'::regclass)
    AND relrowsecurity AND NOT pg_has_role(current_user,relowner,'USAGE')`);
 if(acls.rows[0]?.n!==7)refusal('P5_SCOPE_RLS_REQUIRED');
 const policies=await pool.query(`SELECT policyname FROM pg_policies
  WHERE (schemaname,tablename) IN (('game','players'),('game','rooms'),('game','turn_receipts'),
   ('qa_durable_match','waiting'),('qa_durable_match','seats'),('qa_roll_relay','connections'),('qa_roll_relay','commands'))
   AND roles && ARRAY['public',$1]::name[]`,[scope.writerRole]);
 const expected=['p5_players_read','p5_room_read','p5_room_insert','p5_room_update','p5_receipt_read','p5_receipt_insert',
  'p5_queue_exact','p5_seat_exact','p5_connection_exact','p5_command_exact'];
 const observed=policies.rows.map(row=>row.policyname).sort().join(',');
 if(observed!==expected.sort().join(','))refusal('P5_SCOPE_POLICY_DRIFT');
}
async function verifyWriterExpiry(pool,scope){
 const r=await pool.query(`SELECT floor(extract(epoch FROM rolvaliduntil)*1000)::bigint::text AS end_ms
  FROM pg_roles WHERE rolname=session_user AND rolcanlogin AND rolvaliduntil>'-infinity'::timestamptz
  AND rolvaliduntil<'infinity'::timestamptz`);
 if(r.rowCount!==1||r.rows[0].end_ms!==String(scope.cutoffMs))refusal('P5_HOST_ROLE_EXPIRY');
}
// Never enabled by an environment setting. Replaced only in loopback QA.
function loadScope(){return null;}
module.exports={ROLE,writerRoleForBinding,scopeConfig,verifyWriter,verifyWriterExpiry,loadScope};
