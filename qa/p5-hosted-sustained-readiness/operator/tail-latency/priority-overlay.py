"""After pool-lanes.py, replace fixed lanes with a priority scheduler using one physical pool."""
from pathlib import Path
import shutil,sys
d=Path(sys.argv[1])/'backend/supabase';here=Path(__file__).parent
shutil.copyfile(here/'priority-pool.cjs',d/'priority-pool.cjs')
p=d/'game-store.cjs';s=p.read_text()
a="const {createPoolLanes}=require('./pool-lanes.cjs');"
assert s.count(a)==1
s=s.replace(a,"const {makePriorityPool}=require('./priority-pool.cjs');")
a=" const lanes=createPoolLanes(Pool,poolConnectionOptions(connectionString)),pool=lanes.general;"
assert s.count(a)==1
s=s.replace(a,""" const options=poolConnectionOptions(connectionString);
 if(options.max!==2||options.connectionTimeoutMillis!==1200)throw Error('invalid local two-slot checkout budget');
 const lanes=makePriorityPool(new Pool(options)),pool=lanes.general;
 globalThis.luckyPriorityPoolStats=lanes.stats;""")
p.write_text(s)
