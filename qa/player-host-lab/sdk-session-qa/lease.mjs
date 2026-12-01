import {createHash,randomBytes} from 'node:crypto';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail=(ok,err)=>{if(!ok)throw Error(err);};
const digest=t=>{
 fail(typeof t==='string'&&/^[a-zA-Z0-9_-]{43}$/.test(t)&&Buffer.from(t,'base64url').toString('base64url')===t,'BAD_CREDENTIAL');
 return createHash('sha256').update(t,'ascii').digest('hex');
};
const LIFE=8*3600000; // Assumption for the isolated proof, not a proposed change to Supabase token TTL.
// The credential issuer accepts only the output of the trusted provider verifier.
export function issuer({db,verifyProvider,clock=Date.now}){
 return {
  async issue(proof){
   const identity=await verifyProvider(proof);
   fail(UUID.test(identity?.uid??'')&&UUID.test(identity?.sid??''),'IDENTITY');
   const token=randomBytes(32).toString('base64url');
   const r=await db.query({name:'lease_issue_v1',text:`INSERT INTO session_qa.lease(hash,uid,sid,expires_ms)
    SELECT $1,$2,$3,$4 WHERE NOT EXISTS(SELECT FROM session_qa.revoked_sid WHERE uid=$2 AND sid=$3)`,
    values:[digest(token),identity.uid,identity.sid,clock()+LIFE]});
   fail(r.rowCount===1,'PROVIDER_SESSION_REVOKED');
   return token;
  },
  async revokeBoundProviderSession(identity){
   fail(UUID.test(identity?.uid??'')&&UUID.test(identity?.sid??''),'IDENTITY');
   await db.query({name:'lease_revoke_v1',text:'CALL session_qa.revoke($1,$2,$3)',values:[identity.uid,identity.sid,clock()+LIFE]});
  }
 };
}
export function replica({db,clock=Date.now,checkVip,freshnessMs=15000}){
 let at=-Infinity,cursor=null,pending=null;
 const revoked=new Map(), bindings=new WeakMap();
 const bindingCalls=new WeakSet();
 const fresh=()=>fail(clock()>=at&&clock()-at<=freshnessMs,'REVOCATION_STALE');
 async function poll(){
  if(pending)return pending;
  const task=(async()=>{
   const began=clock();
   const result=await db.query({name:'lease_revocation_feed_v1',
    text:`SELECT h.seq AS head, d.seq, d.uid, d.sid, d.until_ms FROM session_qa.feed_head h
      LEFT JOIN LATERAL(SELECT seq,uid,sid,until_ms FROM session_qa.revocations WHERE seq>$1::bigint ORDER BY seq LIMIT 257)d ON true
      WHERE h.id=1 ORDER BY d.seq`,values:[cursor]});
   fail(result.rows.length>=1&&result.rows.length<=256,'REVOCATION_BACKLOG');
   const head=Number(result.rows[0].head);
   fail(Number.isSafeInteger(head)&&head>=0&&(cursor===null||head>=cursor),'REVOCATION_GAP');
   let next=cursor??head; // a cold worker has no prior sockets; bind always checks the live tombstone
   const rows=result.rows.filter(r=>r.seq!==null);
   for(const r of rows){fail(Number(r.seq)===next+1,'REVOCATION_GAP');next++;}
   fail(next===head,'REVOCATION_GAP');
   fail(clock()>=began&&clock()-began<=freshnessMs,'REVOCATION_STALE');
   for(const row of rows)revoked.set(row.uid+'|'+row.sid,Number(row.until_ms));
   for(const [key,until] of revoked)if(until<=clock())revoked.delete(key);
   cursor=next;at=began;
   return rows.length;
  })();
  pending=task;
  try{return await task;}catch(error){at=-Infinity;throw error;}finally{if(pending===task)pending=null;}
 }
 function validate(id){
  fresh();
  fail(id&&id.exp>clock()&&!revoked.has(id.uid+'|'+id.sid),'GAME_SESSION_DENIED');
 }
 return {poll,
  async bind(socket,token){
   fail(socket.readyState===1&&!bindings.has(socket)&&!bindingCalls.has(socket),'SOCKET_BOUND');
   bindingCalls.add(socket);
   try{
    fresh();
    const {rows}=await db.query({name:'lease_bind_v1',text:`SELECT l.uid,l.sid,l.expires_ms
     FROM session_qa.lease l WHERE l.hash=$1 AND l.expires_ms>$2
       AND NOT EXISTS(SELECT FROM session_qa.revoked_sid r WHERE r.uid=l.uid AND r.sid=l.sid)`,values:[digest(token),clock()]});
    fail(rows.length===1&&socket.readyState===1,'GAME_SESSION_DENIED');
    const identity={uid:rows[0].uid,sid:rows[0].sid,exp:Number(rows[0].expires_ms)};
    validate(identity);bindings.set(socket,identity);
   }finally{bindingCalls.delete(socket);}
  },
  async authorize(socket,mode){
   const id=bindings.get(socket);
   fail(mode==='free'||mode==='vip','MODE_SCOPE');
   fail(socket.readyState===1,'SOCKET_CLOSED');validate(id);
   if(mode==='vip'){
    fail(typeof checkVip==='function'&&await checkVip(id.uid)===true,'VIP_DENIED');
    validate(id);
    fail(bindings.get(socket)===id&&socket.readyState===1,'SOCKET_CHANGED');
   }
   return id.uid;
  },
  detach(socket){bindings.delete(socket);}
 };
}
