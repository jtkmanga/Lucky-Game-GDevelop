'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {Client}=require('pg');
const {render}=require('./render-catalog.cjs');
const {proveStartup}=require('./startup-admission.cjs');
const u=new URL(process.env.LUCKY_CATALOG_OPERATOR_URL);
assert.equal(u.hostname,'127.0.0.1');assert.equal(u.pathname,'/lucky_catalog_qa');
assert.equal(u.username,'lucky_catalog_operator');
const uid=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
const p={run:randomUUID(),ref:'tpwmcozkzlvolehozzri',db:'lucky_catalog_qa',uids:Array.from({length:20},(_,i)=>uid(i+1))};
test('renderer refuses other targets, injection, duplicate UID, and unknown operations',()=>{
 for(const drift of [{ref:'llbkxnazkliskzcureec'},{db:"postgres; DROP SCHEMA game"},{run:'x'},{uids:Array(20).fill(uid(1))}]){
  assert.throws(()=>render({...p,...drift},'prepare'),/INVALID_CATALOG_MANIFEST/);
 }
 assert.throws(()=>render(p,'anything'),/INVALID_CATALOG_MANIFEST/);
 assert.doesNotMatch(render(p,'drop').sql,/\bCASCADE\s*;/i);
});
test('catalog atomic install & exact guarded cleanup with CREATEROLE but not superuser',{timeout:12000},async t=>{
 const op=new Client({connectionString:u.toString(),connectionTimeoutMillis:1000});
 await op.connect();t.after(()=>op.end());
 const privileges=(await op.query('SELECT rolsuper,rolcreaterole FROM pg_roles WHERE rolname=current_user')).rows[0];
 assert.deepEqual(privileges,{rolsuper:false,rolcreaterole:true});
 const {role,sql}=render(p,'prepare');
 let at=performance.now();
 await op.query(sql);
 const setupMs=Math.ceil(performance.now()-at);
 const unloaded=(await op.query('SELECT rolcanlogin FROM pg_roles WHERE rolname=$1',[role])).rows[0];
 assert.equal(unloaded.rolcanlogin,false);
 async function denied(statement,code){
  await assert.rejects(op.query(statement),{code});await op.query('ROLLBACK');
 }
 // Reapplying aborts before reusing or overwriting anything.
 await denied(sql,'P0001');
 assert.equal((await op.query('SELECT count(*)::int AS n FROM lg_p5p_scope.roster')).rows[0].n,20);
 const marker=(await op.query('SELECT intake_stop,expiry FROM lg_p5p_scope.marker')).rows[0];
 const pw=randomBytes(20).toString('hex');
 await op.query(`ALTER ROLE ${role} LOGIN PASSWORD '${pw}' VALID UNTIL '${marker.expiry.toISOString()}'`);
 const wurl=new URL(u);wurl.username=role;wurl.password=pw;
 const writer=new Client({connectionString:wurl.toString(),connectionTimeoutMillis:1000});
 await writer.connect();t.after(()=>writer.end().catch(()=>{}));
 assert.equal((await proveStartup(writer,{run:p.run,ref:p.ref,roster:p.uids,intake:marker.intake_stop.getTime(),
  expiry:marker.expiry.getTime(),timer:1200})).scopeVerified,true);
 await assert.rejects(writer.query('SELECT * FROM game.rooms'),{code:'42501'});
 // No game players and no scores from this DDL test.
 assert.deepEqual((await op.query('SELECT count(*)::int n FROM lg_p5p_game.rooms')).rows,[{n:0}]);
 await denied(render({...p,run:randomUUID()},'retire').sql,'P0001');
 await op.query(render(p,'retire').sql);
 // NOLOGIN is committed independently but does not kill an existing session.
 assert.equal((await writer.query('SELECT 1 n')).rows[0].n,1);
 await denied(render(p,'drop').sql,'P0001');
 await writer.end();
 // A dependency outside the reviewed object list blocks the entire cleanup.
 await op.query('CREATE VIEW game.do_not_drop AS SELECT uid FROM lg_p5p_game.players');
 await denied(render(p,'drop').sql,'2BP01');
 assert.equal((await op.query('SELECT count(*)::int n FROM lg_p5p_scope.marker')).rows[0].n,1);
 assert.ok((await op.query("SELECT to_regclass('lg_p5p_relay.connections') AS t")).rows[0].t);
 await op.query('DROP VIEW game.do_not_drop');
 at=performance.now();
 await op.query(render(p,'drop').sql);
 const dropMs=Math.ceil(performance.now()-at);
 assert.deepEqual((await op.query("SELECT count(*)::int n FROM pg_namespace WHERE nspname LIKE 'lg_p5p_%'")).rows,[{n:0}]);
 assert.deepEqual((await op.query("SELECT count(*)::int n FROM pg_roles WHERE rolname LIKE 'lg_p5p_%'")).rows,[{n:0}]);
 assert.deepEqual((await op.query('SELECT status FROM game.rooms')).rows,[{status:'previous-staging'}]);
 assert.deepEqual((await op.query('SELECT count(*)::int n FROM auth.users')).rows,[{n:1}]);
 t.diagnostic('CATALOG_RESULT '+JSON.stringify({setupMs,dropMs,standaloneRole:true,wrongRunDenied:true,
  activeSessionDenied:true,externalDependencyAborted:true,legacyIntact:true,scopedNamespacesAfter:0,scopedRolesAfter:0}));
});
