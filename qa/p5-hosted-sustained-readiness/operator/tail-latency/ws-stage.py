"""Preserve the same user-visible error and capture non-sensitive local WS action stages."""
from pathlib import Path
import sys
p=Path(sys.argv[1])/'backend/railway/secure-server.cjs';s=p.read_text()
a="""  try{await handle(ws,JSON.parse(raw.toString()));}
  catch(e){
   console.error('WS action rejected',e.code||e.message);"""
b="""  let action='parse';
  try{
   const msg=JSON.parse(raw.toString());
   action=['join','roll','cancel'].includes(msg?.type)?msg.type:'other';
   await handle(ws,msg);
  }
  catch(e){
   const cause=e.code&&/^[A-Z0-9_]{1,40}$/.test(e.code)?e.code:
    (e.message==='timeout exceeded when trying to connect'?'POOL_CHECKOUT_TIMEOUT':'UNCLASSIFIED');
   console.error('QA WS action',JSON.stringify({action,cause}));"""
assert s.count(a)==1
p.write_text(s.replace(a,b))
