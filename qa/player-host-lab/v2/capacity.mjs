import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {createRoom} from './host-authority.mjs';
import {decode} from '../packed-receipt.mjs';
const rules=createRequire(import.meta.url)(resolve(process.env.LUCKY_RULES_PATH));
const count=2500, batch=32, turns=5, seats=['lab-a','lab-b','lab-c','lab-d'], active=[];
const mem=()=>process.memoryUsage().rss;
global.gc?.();const initialRss=mem(),began=performance.now();
for(let i=0;i<count;i+=batch){
 const rr=await Promise.all(Array.from({length:Math.min(batch,count-i)},(_,j)=>createRoom({rules,room:'room-lab-'+(i+j),members:seats,
  now:()=>1800000000000,mono:()=>0,rng:max=>max===6?5:11})));
 const c=await Promise.all(rr.map(async room=>({room,claims:await Promise.all(seats.map(uid=>room.join(uid)))})));
 active.push(...c);
}
const initMs=performance.now()-began;
global.gc?.();const armedRss=mem();
const load=process.cpuUsage(),at=performance.now();let expected=0;
for(let rev=0;rev<turns;rev++)for(let i=0;i<count;i+=batch){
 await Promise.all(active.slice(i,i+batch).map(async ({room,claims})=>{
   const p=await room.roll(claims[rev%4],{epoch:1,rev});
   assert.equal(p.byteLength,83);expected++;
 }));
}
const elapsed=performance.now()-at,cpu=process.cpuUsage(load);
assert.equal(expected,count*turns);
assert.equal(active.reduce((n,x)=>n+x.room.metrics.moves,0),expected);
for(const x of [active[0],active.at(-1)]){
 const pub=await crypto.subtle.importKey('jwk',x.room.publicKey,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 const repair=await x.room.repair(x.claims[0],{epoch:1,rev:0});
 assert.equal(repair.packets.length,turns);
 assert.equal((await decode(x.room.ctx,repair.packets.at(-1),pub)).rev,turns);
}
global.gc?.();
console.log(JSON.stringify({scope:'authority only; no 10k sockets, RTC, DB or hosting',rooms:count,admittedSyntheticIdentities:count*seats.length,
  committed:expected,initMs,elapsedMs:elapsed,cpuMs:(cpu.user+cpu.system)/1000,
  cpuMsPerAction:(cpu.user+cpu.system)/expected/1000,initialRss,armedRss,finishRss:mem()}));
