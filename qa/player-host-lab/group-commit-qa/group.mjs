import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {deflateRawSync,inflateRawSync} from 'node:zlib';

export function encodeCheckpoint(state) {
  const raw=Buffer.from(JSON.stringify(state));
  assert.ok(raw.length<=65536);
  const out=Buffer.concat([Buffer.from([1]),deflateRawSync(raw,{level:1})]);
  assert.ok(out.length<=8192);
  return out;
}
export function restoreCheckpoint(b) {
  assert.equal(b[0],1);
  return JSON.parse(inflateRawSync(b.subarray(1),{maxOutputLength:65536}).toString());
}
export function pack(entries) {
  assert.ok(entries.length>=1&&entries.length<=128);
  const sorted=[...entries].sort((a,b)=>a.room-b.room);
  let last=0;
  return Buffer.concat(sorted.map(({room,epoch,rev,move,checkpoint,awards})=>{
    assert.ok(room>last&&move.length===11);
    last=room;
    const n=checkpoint?.length??0;
    assert.ok(n<=8192&&(!awards||n>0&&awards.length===4));
    const b=Buffer.alloc(19+n+(awards?8:0));
    b.writeUInt16BE(room); b.writeUInt8(epoch,2); b.writeUInt16BE(rev,3);
    b.writeUInt8(awards?1:0,5);b.writeUInt16BE(n,6);
    move.copy(b,8);
    if(checkpoint)checkpoint.copy(b,19);
    awards?.forEach((p,i)=>b.writeUInt16BE(p,19+n+2*i));
    return b;
  }));
}

// Only resolves a queued item after the database returned durable ACK.
// Do not retry unknown outcomes here. Caller must reconcile and fence.
export function queue({holdMs,write,limit=128}) {
  let buf=[],timer=null,busy=false,failed=false;
  const keys=new Set();
  const kick=()=>{
    clearTimeout(timer);timer=null;
    if(busy||failed||!buf.length)return;
    busy=true;
    const batch=buf;buf=[];
    void (async()=>{
      try {
        await write(batch.map(x=>x.event));
        for(const e of batch){keys.delete(e.event.room);e.resolve();}
      } catch(error) {
        failed=true;
        for(const e of [...batch,...buf])e.reject(error);
        buf=[];keys.clear();
      } finally {
        busy=false;
        if(buf.length)schedule();
      }
    })();
  };
  function schedule(){
    if(timer||busy||failed)return;
    const wait=Math.max(0,holdMs-(performance.now()-buf[0].at));
    timer=setTimeout(kick,wait);
  }
  return event=>new Promise((resolve,reject)=>{
    if(failed||keys.has(event.room)||buf.length>=limit){reject(Error('queue fence or backpressure'));return;}
    keys.add(event.room);buf.push({event,resolve,reject,at:performance.now()});
    if(buf.length===limit&&!busy)kick();else schedule();
  });
}
