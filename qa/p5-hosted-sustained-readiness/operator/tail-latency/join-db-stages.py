"""Label verified-join failure at room lookup, profile persistence, or queue registration."""
from pathlib import Path
import sys
p=Path(sys.argv[1])/'backend/railway/secure-server.cjs';s=p.read_text()
def edit(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b)
edit("async function enterSharedQueue(ws,uid,name){","""async function joinDbStage(stage,task){
 try{return await task();}
 catch(error){error.qaJoinStage=stage;throw error;}
}
async function enterSharedQueue(ws,uid,name){""")
edit(" await timed('player',()=>store.player(uid,name));"," await joinDbStage('ordering_profile',()=>timed('player',()=>store.player(uid,name)));")
edit("}else savedRoomId=await store.findResumableRoomForUid(uid);","}else savedRoomId=await joinDbStage('resumable_uid',()=>store.findResumableRoomForUid(uid));")
edit("const task=timed('register',()=>sharedQueue.register(e.uid,'free',e.generation));","const task=joinDbStage('durable_queue_register',()=>timed('register',()=>sharedQueue.register(e.uid,'free',e.generation)));")
edit("console.error('QA WS action',JSON.stringify({action,cause}));","console.error('QA WS action',JSON.stringify({action,cause,stage:e.qaJoinStage??null}));")
edit("catch(err){console.error('Queue registration deferred',err.code||'QUEUE_REGISTER_FAILED');}","catch(err){console.error('QA WS action',JSON.stringify({action:'joinDeferred',stage:err.qaJoinStage??null,cause:err.code||'QUEUE_REGISTER_FAILED'}));}")
p.write_text(s)
