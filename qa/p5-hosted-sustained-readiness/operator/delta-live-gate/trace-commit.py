"""QA-only transaction stage labels. Never change SQL or retry a turn."""
from pathlib import Path
import sys
b=Path(sys.argv[1])/'backend'
p=b/'supabase/room-lease-store.cjs';s=p.read_text()
def edit(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b)
edit('   const client=await pool.connect();\n   let begun=false,commitIssued=false,destroyClient=false;',
'''   const traceStart=performance.now();
   let trace='checkout',client;
   try{client=await pool.connect();}
   catch(error){error.qaStage=trace;error.qaElapsedMs=Math.round(performance.now()-traceStart);throw error;}
   let begun=false,commitIssued=false,destroyClient=false;''')
edit('    if(fencedAward)await beginAwardPeriod(client,boundMode);','    trace="begin";\n    if(fencedAward)await beginAwardPeriod(client,boundMode);')
edit('     await lockRelay(client,','     trace="lock_relay";\n     await lockRelay(client,')
edit('    // UPDATE alone can evaluate target expressions','    trace="lock_room";\n    // UPDATE alone can evaluate target expressions')
edit('    const state=storedGame(game,pilot,roomId);','    trace="update_room";\n    const state=storedGame(game,pilot,roomId);')
edit('    for(const award of awards){\n     if(award.mode!==mode','    trace="awards";\n    for(const award of awards){\n     if(award.mode!==mode')
edit('    const receiptResult=await client.query(','    trace="receipt";\n    const receiptResult=await client.query(')
edit("     const result=await client.query('DELETE FROM", "     trace='consume_command';\n     const result=await client.query('DELETE FROM")
edit("    commitIssued=true;\n    const committed=await", "    trace='commit';\n    commitIssued=true;\n    const committed=await")
edit("    if(commitIssued){\n     destroyClient=true;", "    const qaElapsedMs=Math.round(performance.now()-traceStart);\n    error.qaStage=trace;error.qaElapsedMs=qaElapsedMs;\n    if(commitIssued){\n     destroyClient=true;")
edit("     ambiguous.cause=error;\n     throw ambiguous;", "     ambiguous.cause=error;ambiguous.qaStage=trace;ambiguous.qaElapsedMs=qaElapsedMs;\n     throw ambiguous;")
p.write_text(s)
p=b/'railway/secure-server.cjs';s=p.read_text()
a="  console.error('Turn commit failed',e.code||e.message);"
assert s.count(a)==1
s=s.replace(a,"""  const kind=e.code&&/^[A-Z0-9_]{1,40}$/.test(e.code)?e.code:'NO_SQLSTATE';
  console.error('QA turn stage',JSON.stringify({stage:e.qaStage??'pre_transaction',sqlState:kind,elapsedMs:e.qaElapsedMs??null}));""")
p.write_text(s)
