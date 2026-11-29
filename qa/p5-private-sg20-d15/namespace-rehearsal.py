#!/usr/bin/env python3
"""Materialize a *local-only* projected candidate; never run against a server."""
from pathlib import Path
import hashlib
import re
import sys

root = Path(sys.argv[1]).resolve()
target = root / "railway-runtime"
if (sys.argv[2:] != ["--disposable-loopback"]
    or not (root / "qa/p5-queue-int-d15/multi-watchdog.cjs").is_file()):
    raise SystemExit("Requires a disposable watchdog fixture checkout")
if not __debug__:
    raise SystemExit("Do not run with Python assertion checks disabled")
modules = {
    "railway/shared-free-queue.cjs": "5977ce8554b34c1498de8386efe63e09bb6362525aca286e4c4a14707cedd47c",
    "railway/remote-room-feed.cjs": "46015e03a274bbe9ab4a788078d50d205113ba600822c39831315fa1298b97ee",
    "railway/roll-mailbox.cjs": "63373d81c46bce7987227513ea6f55bc8e2cad1148123a26764d382a37baabda",
    "supabase/room-lease-store.cjs": "edcfc1084bdaa8319d8979bbdd4df40c8da9fca15c4494824a7d06668f09483a",
    "supabase/game-store.cjs": "71f660fcb3d37ca9b3662ef47407c5b944c390af3b50851d343a68591bbf5a72",
}
aliases = {
    "game": "lg_p5p_game",
    "auth": "lg_p5p_fixture_auth",
    "qa_durable_match": "lg_p5p_queue",
    "qa_roll_relay": "lg_p5p_relay",
    "qa_cutoff_lab": "lg_p5p_scope",
    "lucky_game_server_login": "lg_p5p_writer",
    "lucky_game_runtime": "lg_p5p_runtime",
    "lucky_cutoff_qa_owner": "lg_p5p_scope_owner",
    "lucky_vip_pair_guard": "lg_p5p_vip_guard",
}
# SQL identifiers only in the audited 5 native modules. Never replace JS
# object game.players, or the identity verifier in the application.
objects = r"players|rooms|turn_receipts|score_events|orders|vip_entitlements|lock_vip_pair|staging_acceptance_binding"
qualifiers = re.compile(r"\bgame\.(?:" + objects + r")\b")
def transform_js(s):
    s = qualifiers.sub(lambda m: "lg_p5p_game." + m[0][5:], s)
    for a in ("qa_durable_match", "qa_roll_relay", "lucky_game_server_login", "lucky_game_runtime"):
        s = re.sub(r"\b"+a+r"\b", aliases[a], s)
    return re.sub(r"""(['"])game\1""", lambda m:m[1]+"lg_p5p_game"+m[1], s).replace("451750,1282","451750,5201")

def fixture(s, pure_sql=False):
    if pure_sql:
        for a,b in aliases.items():
            s = re.sub(r"\b"+a+r"\b", b, s)
        return s
    s=transform_js(s)
    s=re.sub(r"\bqa_cutoff_lab\b",aliases["qa_cutoff_lab"],s)
    return re.sub(r"\bauth\.users\b", "lg_p5p_fixture_auth.users",s)

def replace(path,s):
    path.write_text(s,encoding="utf-8")

manifest={}
pending={}
for name,expected in modules.items():
    original = root / "backend" / name
    packaged = target / "backend" / name
    before = original.read_bytes()
    assert before == packaged.read_bytes(), name
    text = before.decode("utf-8")
    after = transform_js(text)
    assert after != text and not qualifiers.search(after), name
    manifest[name]=hashlib.sha256(before).hexdigest()
    assert manifest[name]==expected, "Wrong pinned runtime: "+name
    pending[packaged]=after
for p,content in pending.items():
    replace(p,content)
for name in (
    "backend/supabase/001_game_private_schema.sql",
    "backend/supabase/002_room_lease_draft.sql",
    "backend/supabase/003_turn_receipts_draft.sql",
    "backend/supabase/004_railway_runtime_access_PROPOSAL.sql",
    "backend/supabase/005_restricted_login_no_password.sql",
    "qa/p5-durable-d15/bootstrap.sql",
    "qa/p5-durable-d15/vip-bootstrap.sql",
    "qa/p5-durable-d15/schema.sql",
    "qa/p5-relay-d15/mailbox.sql",
    "qa/p5-queue-int-d15/shared-fixture.sql",
    "qa/p5-queue-int-d15/multi-cutoff.sql",
):
    p=root/name
    replace(p,fixture(p.read_text(),True))
for suffix in ("preload.cjs","sync.test.cjs","multi-watchdog.cjs","run-local.sh"):
    p=root/"qa/p5-queue-int-d15"/suffix
    replace(p,fixture(p.read_text()))
print("Projected five native modules into a disposable checkout")
for name,digest in manifest.items():
    print(digest,name)

# Test isolation while the original lock is actually held and the original
# data namespaces coexist. The sentinel setup is for a clean scratch DB.
base=root/"qa/p5-queue-int-d15"
p=base/"multi-cutoff.sql"
s=p.read_text()
setup="""
CREATE SCHEMA game;
CREATE SCHEMA auth;
CREATE TABLE game.rooms (room_id uuid PRIMARY KEY, status text NOT NULL);
CREATE TABLE auth.users(id uuid PRIMARY KEY);
INSERT INTO game.rooms VALUES('00000000-0000-4000-8000-000000000001','legacy-sentinel');
INSERT INTO auth.users VALUES('00000000-0000-4000-8000-000000000001');
REVOKE ALL ON SCHEMA game,auth FROM PUBLIC,lg_p5p_writer,lg_p5p_runtime;
"""
anchor="CREATE ROLE lg_p5p_scope_owner"
assert s.count(anchor)==1
replace(p,s.replace(anchor,setup+"\n"+anchor))
p=base/"sync.test.cjs"
s=p.read_text()
anchor=" assert.equal((await probe.query('SHOW transaction_timeout'))"
assert s.count(anchor)==1
s=s.replace(anchor,""" await assert.rejects(probe.query('SELECT * FROM game.rooms'),{code:'42501'});
 await assert.rejects(probe.query('SELECT * FROM auth.users'),{code:'42501'});
 // A leaked legacy advisory-lock key would now block native admission.
 await owner.query('SELECT pg_advisory_lock(451750,1282)');
"""+anchor)
anchor=" t.diagnostic('MULTI_CUTOFF"
assert s.count(anchor)==1
s=s.replace(anchor,""" assert.deepEqual((await owner.query('SELECT status FROM game.rooms')).rows,[{status:'legacy-sentinel'}]);
 assert.equal((await owner.query('SELECT count(*)::int n FROM auth.users')).rows[0].n,1);
"""+anchor)
assert s.count("drainNewWriteDenied:true,lateDbWriteDenied")==1
replace(p,s.replace("drainNewWriteDenied:true,lateDbWriteDenied",
                    "legacyRowsPreserved:true,legacyLockHeld:true,drainNewWriteDenied:true,lateDbWriteDenied"))
