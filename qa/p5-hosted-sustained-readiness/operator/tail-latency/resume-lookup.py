"""Optional local candidate: batch read-only verified-UID lookup; preserve downstream gates."""
from pathlib import Path
import sys,shutil
d=Path(sys.argv[1])/'backend/supabase';p=d/'game-store.cjs';s=p.read_text()
shutil.copyfile(Path(__file__).parent/'resume-lookup.cjs',d/'resume-lookup.cjs')
a="const {Pool}=require('pg');"
assert s.count(a)==1
s=s.replace(a,a+"\nconst {makeResumeLookup}=require('./resume-lookup.cjs');")
a=' const leases=createRoomLeaseStore(pool,pilot),turnLeases=createRoomLeaseStore(lanes.turn,pilot);'
assert s.count(a)==1
s=s.replace(a,a+'\n const resumable=makeResumeLookup(pool);')
a="""   const r=await pool.query(
     "SELECT room_id FROM lg_p5p_game.rooms WHERE status='playing' AND seats @> jsonb_build_array(jsonb_build_object('uid',$1::text)) ORDER BY created_at DESC LIMIT 1",
     [uid]
   );
   return r.rows[0]?.room_id||null;"""
assert s.count(a)==1
p.write_text(s.replace(a,"   return resumable.find(uid);"))
