// Experimental authority payload only; not enabled in the WebRTC run.
// Each socket needs an authenticated match identifier and signed time origin.
const ENC=new TextEncoder(), SIZE=19, SIG=64;
const ALG={name:'ECDSA',hash:'SHA-256'};
function check(ok){if(!ok)throw Error('INVALID_PACKED_RECEIPT');}
function context({room,origin}) {
 check(typeof room==='string'&&/^[a-zA-Z0-9-]{8,80}$/.test(room)&&Number.isSafeInteger(origin)&&origin>0);
 return ENC.encode('lucky-qa-receipt-v1\0'+room+'\0'+origin+'\0');
}
function signedBytes(ctx, body){
 const prefix=context(ctx), out=new Uint8Array(prefix.length+SIZE);
 out.set(prefix);out.set(body,prefix.length);return out;
}
const uint=(x,n)=>Number.isInteger(x)&&x>=0&&x<=n;
export async function encode(ctx, evt, privateKey){
 const body=new Uint8Array(SIZE),v=new DataView(body.buffer);
 const skip=evt.kind==='skip',delay=evt.deadline-ctx.origin;
 check(evt.room===ctx.room&&uint(evt.epoch,0xffffffff)&&evt.epoch>0&&uint(evt.rev,0xffffffff)&&evt.rev>0&&uint(evt.actor,3)&&
  (skip?evt.dice===undefined&&evt.salt===undefined:evt.kind==='roll'&&uint(evt.dice,6)&&evt.dice>0&&uint(evt.salt,0xffffffff))&&uint(delay,0xffffffff));
 v.setUint8(0,1);v.setUint32(1,evt.epoch);v.setUint32(5,evt.rev);
 v.setUint8(9,evt.actor+(skip?4:0));v.setUint8(10,skip?0:evt.dice);
 v.setUint32(11,skip?0:evt.salt);v.setUint32(15,delay);
 const sig=new Uint8Array(await crypto.subtle.sign(ALG,privateKey,signedBytes(ctx,body)));
 check(sig.byteLength===SIG);const out=new Uint8Array(SIZE+SIG);
 out.set(body);out.set(sig,SIZE);return out;
}
export async function decode(ctx, packet, publicKey){
 check(packet instanceof Uint8Array&&packet.byteLength===SIZE+SIG);
 const body=Uint8Array.from(packet.subarray(0,SIZE));
 check(await crypto.subtle.verify(ALG,publicKey,Uint8Array.from(packet.subarray(SIZE)),signedBytes(ctx,body)));
 const v=new DataView(body.buffer),kind=v.getUint8(9),skip=Boolean(kind&4),dice=v.getUint8(10),salt=v.getUint32(11);
 check(v.getUint8(0)===1&&kind<8&&v.getUint32(1)>0&&v.getUint32(5)>0&&(skip?dice===0&&salt===0:dice>=1&&dice<=6));
 return {room:ctx.room,epoch:v.getUint32(1),rev:v.getUint32(5),actor:kind&3,kind:skip?'skip':'roll',
  ...(skip?{}:{dice,salt}),deadline:ctx.origin+v.getUint32(15)};
}
