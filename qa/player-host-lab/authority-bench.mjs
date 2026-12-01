import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {createAuthority} from './authority.mjs';
const rules=createRequire(import.meta.url)(resolve(process.env.LUCKY_RULES_PATH));
const rooms=2500,turnsPerRoom=5,batch=32;
function mem(){const m=process.memoryUsage();return {rss:m.rss,heapUsed:m.heapUsed};}
global.gc?.();
const idle=mem();
const t=performance.now(),instances=[];
for(let i=0;i<rooms;i+=batch){
 instances.push(...await Promise.all(Array.from({length:Math.min(rooms-i,batch)},(_,j)=>
   createAuthority(rules,{now:()=>1800000000000,seed:i+j}))));
}
global.gc?.();
const afterRoomCreation=mem(),creationMs=performance.now()-t;
let authorityOut=0,turns=0;
const start=performance.now(),cpu=process.cpuUsage();
for(let rev=0;rev<turnsPerRoom;rev++){
 for(let i=0;i<rooms;i+=batch){
  await Promise.all(instances.slice(i,i+batch).map(async a=>{
   const receipt=await a.submit(a.tokens[rev%4],{room:'free4-lab',epoch:1,rev});
   assert.equal(receipt.data.rev,rev+1);turns++;
   authorityOut+=Buffer.byteLength(JSON.stringify(receipt));
  }));
 }
}
const elapsedMs=performance.now()-start,compute=process.cpuUsage(cpu),coreSeconds=(compute.user+compute.system)/1e6;
global.gc?.();
const finish=mem();
assert.equal(turns,rooms*turnsPerRoom);
assert.equal(instances.reduce((n,a)=>n+a.audit.committedEvents,0),turns);
console.log(JSON.stringify({scope:'offline authority only; no sockets, HTTP, DB, provider or clients',rooms,labTokens:rooms*4,
 turns,creationMs,elapsedMs,coreSeconds,coreMsPerAction:coreSeconds*1000/turns,predictedCpu250ActionsSec:250*coreSeconds/turns,
 actionsPerWallSecond:turns*1000/elapsedMs,responseBodyBytesPerAction:authorityOut/turns,idle,afterRoomCreation,finish}));
