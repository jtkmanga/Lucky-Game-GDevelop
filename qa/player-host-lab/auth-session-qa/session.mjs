import {createPublicKey,createHash,verify as verifySignature} from 'node:crypto';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KID=/^[a-zA-Z0-9_-]{1,80}$/;
const must=(valid,code='UNAUTHENTICATED')=>{if(!valid)throw Error(code);};
const b64=(s,max)=>{
  must(typeof s==='string'&&s.length>0&&s.length<=max&&/^[A-Za-z0-9_-]+$/.test(s));
  const b=Buffer.from(s,'base64url');must(b.toString('base64url')===s);return b;
};
const object=(s,max)=>{
  const o=JSON.parse(b64(s,max).toString('utf8'));
  must(o&&Object.getPrototypeOf(o)===Object.prototype);return o;
};

/** Isolated ES256-only game candidate. No HS256 or remote-identity fallback. */
export function keyring({issuer,fetchKeys,clock=Date.now,ttlMs=300000,missCooldownMs=15000,maxTokenAgeSeconds=3600}){
  const parsed=new URL(issuer);
  must(parsed.protocol==='https:'&&parsed.pathname==='/auth/v1'&&!parsed.username&&!parsed.password&&
    !parsed.search&&!parsed.hash&&issuer===parsed.origin+parsed.pathname&&typeof fetchKeys==='function','ISSUER');
  must(Number.isSafeInteger(ttlMs)&&ttlMs>=1000&&ttlMs<=600000&&
    Number.isSafeInteger(missCooldownMs)&&missCooldownMs>=100&&missCooldownMs<=ttlMs&&
    Number.isSafeInteger(maxTokenAgeSeconds)&&maxTokenAgeSeconds>=60&&maxTokenAgeSeconds<=3600,'POLICY');
  let keys=new Map(),freshUntil=0,lastAttempt=-Infinity,pending=null;
  async function refresh(){
    if(pending)return pending;
    if(clock()-lastAttempt<missCooldownMs)return;
    lastAttempt=clock();
    const task=(async()=>{
      const reply=await fetchKeys(issuer+'/.well-known/jwks.json');
      must(Array.isArray(reply?.keys)&&reply.keys.length<=16,'KEYSET');
      const next=new Map();
      for(const k of reply.keys){
        if(k.kty!=='EC'||k.crv!=='P-256'||k.alg!=='ES256'||k.use!=='sig')continue;
        must(KID.test(k.kid??'')&&!next.has(k.kid)&&!Object.hasOwn(k,'d')&&
          b64(k.x,43).length===32&&b64(k.y,43).length===32,'KEYSET');
        const publicKey=createPublicKey({key:{kty:'EC',crv:'P-256',x:k.x,y:k.y},format:'jwk'});
        const tag=createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('base64url');
        next.set(k.kid,{publicKey,tag});
      }
      keys=next;freshUntil=clock()+ttlMs;
    })();
    pending=task;
    try{await task;}finally{if(pending===task)pending=null;}
  }
  const get=async(kid,miss=false)=>{
    if(clock()>=freshUntil||(miss&&!keys.has(kid)))await refresh();
    must(clock()<freshUntil&&keys.has(kid),'KEY_UNAVAILABLE');
    return keys.get(kid);
  };
  function time(c){
    const now=Math.floor(clock()/1000);
    must(Number.isSafeInteger(c.iat)&&Number.isSafeInteger(c.exp)&&c.iat>0&&c.iat<=now&&
      c.exp>now&&c.exp>c.iat&&c.exp-c.iat<=maxTokenAgeSeconds&&
      (c.nbf===undefined||Number.isSafeInteger(c.nbf)&&c.nbf<=now),'TOKEN_TIME');
  }
  return {
    async verify(token){
      must(typeof token==='string'&&token.length<=8192);
      const parts=token.split('.');must(parts.length===3);
      const [a,b,s]=parts, h=object(a,512), signature=b64(s,86);
      must(h.alg==='ES256'&&KID.test(h.kid??'')&&signature.length===64&&
        Object.keys(h).every(x=>['alg','kid','typ'].includes(x))&&(h.typ===undefined||h.typ==='JWT'));
      const k=await get(h.kid,true);
      must(verifySignature('sha256',Buffer.from(a+'.'+b),{key:k.publicKey,dsaEncoding:'ieee-p1363'},signature));
      const c=object(b,7500);
      must(c.iss===issuer&&c.aud==='authenticated'&&c.role==='authenticated'&&
        c.is_anonymous!==true&&UUID.test(c.sub??'')&&UUID.test(c.session_id??''));
      time(c);
      return Object.freeze({uid:c.sub.toLowerCase(),sid:c.session_id.toLowerCase(),exp:c.exp,iat:c.iat,kid:h.kid,tag:k.tag});
    },
    async assertFresh(identity){
      time(identity);
      const k=await get(identity.kid);
      time(identity);
      must(k.tag===identity.tag,'SIGNING_KEY_CHANGED');
    }
  };
}

export function gameSessions({keys,checkVip}){
  const sockets=new WeakMap(), inflight=new WeakSet();
  return {
    async bind(socket,token){
      must(!sockets.has(socket)&&!inflight.has(socket),'SOCKET_BOUND');
      inflight.add(socket);
      try{const identity=await keys.verify(token);must(socket.readyState===1,'SOCKET_CLOSED');sockets.set(socket,identity);return identity.uid;}
      finally{inflight.delete(socket);}
    },
    async rebind(socket,token){
      const old=sockets.get(socket);must(old&&!inflight.has(socket),'SOCKET_NOT_BOUND');
      inflight.add(socket);
      try{
        const identity=await keys.verify(token);
        must(sockets.get(socket)===old&&socket.readyState===1&&identity.uid===old.uid&&
          identity.sid===old.sid&&identity.exp>old.exp&&identity.iat>old.iat,'SESSION_SCOPE');
        sockets.set(socket,identity);
      }finally{inflight.delete(socket);}
    },
    async authorize(socket,mode){
      const id=sockets.get(socket);must(id&&socket.readyState===1,'SOCKET_NOT_BOUND');
      must(mode==='free'||mode==='vip','MODE'); // No Admin capability from this API.
      await keys.assertFresh(id);
      if(mode==='vip'){
        must(typeof checkVip==='function'&&await checkVip(id.uid)===true,'VIP_DENIED');
        await keys.assertFresh(id);
      }
      must(sockets.get(socket)===id&&socket.readyState===1,'SESSION_CHANGED');
      return id.uid;
    },
    detach(socket){sockets.delete(socket);}
  };
}

/** One in-flight refresh per owning client. Do not replace the SDK scheduler here. */
export function refreshOwner({clock=Date.now,renew,nearMs=30000}){
  let pending=null,lastFailure=-Infinity,renewedThrough=0;
  return async ({active,expiresAtMs})=>{
    must(Number.isSafeInteger(expiresAtMs)&&expiresAtMs>0,'SESSION_TIME');
    if(active!==true||expiresAtMs<=renewedThrough||expiresAtMs-clock()>nearMs)return false;
    if(pending)return pending;
    must(clock()-lastFailure>=5000,'REFRESH_BACKOFF');
    const task=(async()=>{await renew();renewedThrough=expiresAtMs;return true;})();
    pending=task;
    try{return await task;}catch(err){lastFailure=clock();throw err;}finally{if(pending===task)pending=null;}
  };
}
