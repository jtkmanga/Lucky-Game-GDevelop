"""Use a reserved PostgreSQL connection for gameplay within the same 2-slot local budget."""
from pathlib import Path
import shutil,sys
d=Path(sys.argv[1])/'backend/supabase';here=Path(__file__).parent
p=d/'game-store.cjs';s=p.read_text()
shutil.copyfile(here/'pool-lanes.cjs',d/'pool-lanes.cjs')
def edit(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b)
edit("const {Pool}=require('pg');","const {Pool}=require('pg');\nconst {createPoolLanes}=require('./pool-lanes.cjs');")
edit(" const pool=new Pool(hosted?hosted.poolOptions():poolConnectionOptions(connectionString));\n const leases=createRoomLeaseStore(pool,pilot);",""" if(hosted)throw Error('LOCAL_PROFILE_NOT_DEPLOYABLE');
 const lanes=createPoolLanes(Pool,poolConnectionOptions(connectionString)),pool=lanes.general;
 const leases=createRoomLeaseStore(pool,pilot),turnLeases=createRoomLeaseStore(lanes.turn,pilot);""")
edit(" const mailbox=!pilot&&(scope||enableRollMailbox())?rollMailbox(pool):null;",""" const bgMailbox=!pilot&&(scope||enableRollMailbox())?rollMailbox(pool):null;
 const turnMailbox=bgMailbox?rollMailbox(lanes.turn):null;
 const mailbox=bgMailbox?{...bgMailbox,pulse:turnMailbox.pulse,ready:turnMailbox.ready}:null;""")
edit("  renewRoomLease:leases.renew,\n  renewRoomLeaseBatch:leases.renewBatch,","  renewRoomLease:turnLeases.renew,\n  renewRoomLeaseBatch:turnLeases.renewBatch,")
edit("  commitFencedTurn:leases.commitFencedTurn,","  commitFencedTurn:turnLeases.commitFencedTurn,")
edit("async close(){await pool.end();}","async close(){await lanes.close();}")
p.write_text(s)
