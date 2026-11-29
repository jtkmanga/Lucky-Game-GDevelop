#!/usr/bin/env python3
"""Build the local source bundle candidate from an already projected runtime."""
from pathlib import Path
import hashlib,json,re,sys
root=Path(sys.argv[1]).resolve()
run=sys.argv[2]
if sys.argv[3:]!=["--private-candidate-only"] or not re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}",run):
    raise SystemExit('requires disposable projected package and exact run UUID')
role="lg_p5p_"+run.replace("-","")[:24]
native=root/"backend/railway/secure-server.cjs"
s=native.read_text()
if hashlib.sha1(b"blob "+str(len(native.read_bytes())).encode()+b"\0"+native.read_bytes()).hexdigest()!="e9af4beb19b960e1b3dc8581e854698f2b6d1b1a":
    raise ValueError("not exact native source")
engine=(root/"backend/supabase/game-store.cjs").read_text()
if role not in engine or "FROM lg_p5p_game.rooms" not in engine:
    raise ValueError("not projected for this writer role")
def change(s,a,b):
    if s.count(a)!=1: raise ValueError("unreviewed source")
    return s.replace(a,b)
s=change(s,"'use strict';","'use strict';\nconst qa=require('../../private-runtime-context.cjs').get();")
s=change(s,"const supabaseConfig=hosted?{origin:hosted.origin,key:hosted.key}:readConfig();","const supabaseConfig={};")
s=change(s,"createRailwayStore(process.env.DATABASE_URL,","createRailwayStore(qa.dsn,")
s=change(s,"const MAX_CONNECTIONS=500;","const MAX_CONNECTIONS=10;")
s=change(s,"Boolean(writeScope&&Date.now()>=writeScope.cutoffMs)","(Date.now()>=qa.m.intake)")
s=change(s,"const auth=hosted?await authenticateHosted(hosted,msg):await requirePlayerIdentity(msg);",
    "const auth=qa.auth.identify(msg,qa.side);")
a=s.index(" if(u.pathname==='/api/supabase-config')")
b=s.index("\n});\nconst wss",a)
s=s[:a]+""" if(u.pathname==='/health'){respondHealth(req,res,{startupReady,shuttingDown});return;}
 res.writeHead(404);res.end('QA does not export public pages');"""+s[b:]
s=change(s,"perMessageDeflate:false});","""perMessageDeflate:false,verifyClient:({req})=>{
 try{return clients.size<MAX_CONNECTIONS&&qa.auth.checkHeader(req.headers['x-lucky-qa-admission'],qa.side);}
 catch{return false;}
}});""")
s=change(s," server,port:PORT,shouldStop:"," server,port:PORT,host:'::',shouldStop:")
s=change(s,"  startupReady=true;","""  startupReady=true;
  const qaRetire=setTimeout(()=>process.kill(process.pid,'SIGTERM'),Math.max(0,qa.m.intake-Date.now()));
  qaRetire.unref();""")
lp=root/"backend/railway/startup-lifecycle.cjs"
ls=lp.read_text()
ls=change(ls,"server,port,shouldStop","server,port,host='0.0.0.0',shouldStop")
ls=change(ls,"server.listen(port,'0.0.0.0')","server.listen(port,host)")
here=Path(__file__).parent
for name in ('private-qa-contract.cjs','private-runtime-context.cjs','private-runner.cjs','private-entry.cjs',
              'startup-admission.cjs','managed-startup-probe.cjs','pooler-preflight.cjs'):
    (root/name).write_bytes((here/name).read_bytes())
native.write_text(s);lp.write_text(ls)
(root/'compiled-run.json').write_text(json.dumps({'run':run,'role':role,'runtimeBase':'ac871876e45b3885de3ee8f6719e414c5073c5b8'})+'\n')
pkg=root/'package.json'
data=json.loads(pkg.read_text())
data['scripts']['start']='node private-entry.cjs'
pkg.write_text(json.dumps(data,indent=2)+'\n')
