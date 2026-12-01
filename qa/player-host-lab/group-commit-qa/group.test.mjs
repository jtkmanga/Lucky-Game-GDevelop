import assert from 'node:assert/strict';
import {test} from 'node:test';
import {queue,pack,encodeCheckpoint,restoreCheckpoint} from './group.mjs';
const row=room=>({room,epoch:1,rev:1,move:Buffer.alloc(11)});
test('no callback until durable ACK, one queued event per room',async()=>{
 let release, didWrite;
 const started=new Promise(r=>didWrite=r);
 let acknowledged=false;
 const push=queue({holdMs:1,write:rows=>{assert.deepEqual(rows,[row(1)]);didWrite();return new Promise(r=>{release=r;});}});
 const first=push(row(1)).then(()=>{acknowledged=true;});
 await started;
 assert.equal(acknowledged,false);
 await assert.rejects(push(row(1)),/fence/);
 release(); await first;
 assert.equal(acknowledged,true);
});
test('batch order is deterministic and repeated rooms rejected',()=>{
 const a=row(1), b=row(2);
 assert.deepEqual(pack([b,a]),pack([a,b]));
 assert.throws(()=>pack([a,a]));
});
test('unknown checkpoint codec is rejected',()=>{
 const cp=encodeCheckpoint({revision:22,points:[10,0]});
 assert.deepEqual(restoreCheckpoint(cp),{revision:22,points:[10,0]});
 cp[0]=2;assert.throws(()=>restoreCheckpoint(cp));
});
test('bounded queue rejects excess, and failed write rejects pending rooms',async()=>{
 let fail, start;
 const started=new Promise(r=>start=r);
 const push=queue({holdMs:100,limit:1,write:()=>{start();return new Promise((_,reject)=>{fail=reject;});}});
 const first=assert.rejects(push(row(1)),/uncertain/);
 await started;
 const second=assert.rejects(push(row(2)),/uncertain/);
 await assert.rejects(push(row(3)),/backpressure/);
 fail(Error('uncertain commit'));
 await Promise.all([first,second]);
 await assert.rejects(push(row(4)),/fence/);
});
