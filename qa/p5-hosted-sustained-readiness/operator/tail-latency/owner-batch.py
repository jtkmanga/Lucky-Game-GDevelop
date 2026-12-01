"""Unmounted candidate for parallel processing of independent local QA rooms."""
from pathlib import Path
import sys,shutil
b=Path(sys.argv[1])/'backend/railway';p=b/'secure-server.cjs';s=p.read_text()
shutil.copyfile(Path(__file__).parent/'owner-batch.cjs',b/'owner-batch.cjs')
a="const {canPulse}=require('./pulse-window.cjs');"
assert s.count(a)==1;s=s.replace(a,a+"\nconst {drainOwnerBatch}=require('./owner-batch.cjs');")
a="""    for(const command of ready){
     const room=rooms.get(command.room_id);
     if(!room||room.halted||room.busy||room.game.over||
        String(room.leaseEpoch)!==command.lease_epoch||String(room.revision)!==command.revision||
        room.seats[room.game.current]?.uid!==command.uid)continue;"""
b="""    await drainOwnerBatch(ready,async command=>{
     const room=rooms.get(command.room_id);
     if(!room||room.halted||room.busy||room.game.over||
        String(room.leaseEpoch)!==command.lease_epoch||String(room.revision)!==command.revision||
        room.seats[room.game.current]?.uid!==command.uid)return;"""
assert s.count(a)==1;s=s.replace(a,b)
a="""     lastRelayProgress=performance.now();
    }
   }"""
assert s.count(a)==1
p.write_text(s.replace(a,"""     lastRelayProgress=performance.now();
    });
   }"""))
