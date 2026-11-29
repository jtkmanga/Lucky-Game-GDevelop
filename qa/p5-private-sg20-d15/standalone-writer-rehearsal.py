#!/usr/bin/env python3
"""Local QA only. Run on the already projected disposable checkout."""
from pathlib import Path
import re, sys, uuid
root=Path(sys.argv[1]).resolve()
if sys.argv[2:]!=["--disposable-loopback"] or not (root/"qa/p5-queue-int-d15/multi-cutoff.sql").is_file():
    raise SystemExit("requires disposable projected checkout")
run=uuid.uuid4()
role="lg_p5p_"+run.hex[:24]
base=root/"qa/p5-queue-int-d15"
def edit(p,fn):
    s=p.read_text()
    p.write_text(fn(s))
def change(s,a,b):
    if s.count(a)!=1: raise ValueError("fixture does not match: "+a[:60])
    return s.replace(a,b)
# Grant directly to the login. There must be no runtime-role membership.
sql=root/"backend/supabase"
edit(sql/"004_railway_runtime_access_PROPOSAL.sql",lambda s:change(s,
 "NOBYPASSRLS INHERIT;","NOBYPASSRLS NOINHERIT;"))
(sql/"005_restricted_login_no_password.sql").write_text("""-- Disposable direct-grant role activation, no inherited parent.
ALTER ROLE lg_p5p_runtime LOGIN PASSWORD NULL;
""")
edit(base/"multi-cutoff.sql",lambda s:change(s,
 " singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),",
 """ singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 run_id uuid NOT NULL,
 project_ref text NOT NULL CHECK(project_ref='tpwmcozkzlvolehozzri'),
 writer name NOT NULL,
 roster_hash text NOT NULL CHECK(roster_hash ~ '^[a-f0-9]{64}$'),
 player_limit smallint NOT NULL CHECK(player_limit=20),
 room_limit smallint NOT NULL CHECK(room_limit=5),"""))
edit(base/"multi-cutoff.sql",lambda s:change(s,
 "GRANT USAGE ON SCHEMA lg_p5p_scope TO lg_p5p_writer;",
 """GRANT USAGE ON SCHEMA lg_p5p_scope TO lg_p5p_writer;
GRANT SELECT ON lg_p5p_scope.marker TO lg_p5p_writer;"""))
p=base/"sync.test.cjs"
s=p.read_text()
s=change(s," await owner.connect();await probe.connect();"," await owner.connect();")
s=change(s,""" const marker=(await owner.query(`INSERT INTO lg_p5p_scope.marker(intake_stop,expiry)
  SELECT t+interval '6500ms',t+interval '8500ms' FROM (SELECT clock_timestamp() t) s
  RETURNING intake_stop,expiry`)).rows[0];""",f"""
 const run='{run}', appRole='lg_p5p_writer', ref='tpwmcozkzlvolehozzri';
 const digest=require('node:crypto').createHash('sha256').update(ids.toSorted().join(',')).digest('hex');
 const marker=(await owner.query(`INSERT INTO lg_p5p_scope.marker
  (run_id,project_ref,writer,roster_hash,player_limit,room_limit,intake_stop,expiry)
  SELECT $1,$2,$3,$4,20,5,t+interval '6500ms',t+interval '8500ms' FROM (SELECT date_trunc('milliseconds',clock_timestamp()) t) s
  RETURNING intake_stop,expiry`,[run,ref,appRole,digest])).rows[0];
 const expiry=marker.expiry.toISOString();
 assert.match(expiry,/^\\d{{4}}-\\d{{2}}-\\d{{2}}T\\d{{2}}:\\d{{2}}:\\d{{2}}\\.\\d{{3}}Z$/);
 await owner.query("ALTER ROLE "+appRole+" VALID UNTIL '"+expiry+"'");
 await probe.connect();
 const read=await probe.query(`SELECT m.run_id,m.project_ref,m.writer::text,m.roster_hash,m.player_limit,m.room_limit,
  m.expiry=r.rolvaliduntil AS aligned,
  r.rolcanlogin AND NOT (r.rolinherit OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls) AS restricted,
  r.rolname=session_user AND r.rolname=current_user AS same_role,
  NOT EXISTS(SELECT FROM pg_auth_members WHERE member=r.oid) AS standalone
  FROM lg_p5p_scope.marker m JOIN pg_roles r ON r.rolname=m.writer`);
 assert.deepEqual(read.rows,[{{run_id:run,project_ref:ref,writer:appRole,roster_hash:digest,
  player_limit:20,room_limit:5,aligned:true,restricted:true,same_role:true,standalone:true}}]);
 await assert.rejects(probe.query('UPDATE lg_p5p_scope.marker SET expiry=expiry+interval \\'1 minute\\''),{{code:'42501'}});
 await assert.rejects(probe.query('SELECT * FROM lg_p5p_scope.roster'),{{code:'42501'}});""")
s=change(s,"   await owner.query('DELETE FROM lg_p5p_scope.rooms');","   await owner.query('DELETE FROM lg_p5p_scope.rooms');\n  await owner.query('DELETE FROM lg_p5p_scope.marker');") if "   await owner.query('DELETE FROM lg_p5p_scope.rooms');" in s else change(s,"  await owner.query('DELETE FROM lg_p5p_scope.rooms');","  await owner.query('DELETE FROM lg_p5p_scope.rooms');\n  await owner.query('DELETE FROM lg_p5p_scope.marker');")
s=change(s," await owner.query('ALTER ROLE lg_p5p_writer NOLOGIN');",""" const expired=new Client({connectionString:process.env.LUCKY_QA_WORKER_URL,connectionTimeoutMillis:1000});
 try{await assert.rejects(expired.connect(),{code:'28P01'});}finally{await expired.end();}
 await owner.query('ALTER ROLE lg_p5p_writer NOLOGIN');""" )
s=change(s," t.diagnostic('MULTI_CUTOFF",""" assert.equal((await owner.query('SELECT count(*)::int n FROM lg_p5p_scope.marker')).rows[0].n,0);
 t.diagnostic('MULTI_CUTOFF""")
s=change(s,"legacyRowsPreserved:true,legacyLockHeld:true,","standaloneWriter:true,markerVerified:true,markerMutationDenied:true,expiredLoginDenied:true,legacyRowsPreserved:true,legacyLockHeld:true,")
p.write_text(s)

# Names are audited literals in this fixture. The original unprojected app
# and its schema are never rewritten. Service process guard stays loopback.
for p in [*sql.glob('00[1-5]*.sql'),root/"qa/p5-durable-d15/schema.sql",
 root/"qa/p5-durable-d15/vip-bootstrap.sql",root/"qa/p5-relay-d15/mailbox.sql",
 *[base/n for n in ("multi-cutoff.sql","run-local.sh","sync.test.cjs","preload.cjs","multi-watchdog.cjs")],
 root/"railway-runtime/backend/supabase/game-store.cjs"]:
    edit(p,lambda s:re.sub(r"\blg_p5p_(?:writer|runtime)\b",role,s))
print("Standalone disposable writer and bound marker projection prepared")
