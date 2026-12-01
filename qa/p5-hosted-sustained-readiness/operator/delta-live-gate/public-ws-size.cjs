'use strict';
// Offline JSON frame sample; no endpoint, provider pricing, or browser needed.
// Stateless raw DEFLATE is a sensitivity calculation, not WebSocket wire billing.
const assert=require('node:assert/strict'),{deflateRawSync,inflateRawSync}=require('node:zlib');
const {performance}=require('node:perf_hooks');
const {create,turn,timeout}=require(process.argv[2]);
let seed=0x918728;
const rng=()=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296;};
const out={frames:0,rawBytes:0,deflateLevel1Bytes:0,encodeCpuWallMs:0,exact:0};
for(let i=0;i<25;i++){
 const game=create(['ทดสอบหนึ่ง','ทดสอบสอง','ทดสอบสาม','ทดสอบสี่'],'free',rng,i%5+1);
 for(let rev=1;rev<=54&&!game.over;rev++){
  const actor=game.current;
  let event;if(rev%9===0){timeout(game);event={type:'timeout'};}
  else{const dice=1+Math.floor(rng()*6);event={type:'roll',actor,dice,outcome:turn(game,dice,rng)};}
  if(game.events.length>40)game.events=game.events.slice(-40);
  if(rev%3!==0)continue;
  const src=Buffer.from(JSON.stringify({type:'state',roomId:'00000000-0000-4000-8000-000000000001',revision:rev,seat:rev%4,
   game,deadline:game.over?null:1796123456789,event,rollReadyMs:0}));
  const start=performance.now(),zip=deflateRawSync(src,{level:1});
  out.encodeCpuWallMs+=performance.now()-start;
  assert.deepEqual(inflateRawSync(zip),src);
  out.frames++;out.rawBytes+=src.length;out.deflateLevel1Bytes+=zip.length;out.exact++;
 }
}
console.log(JSON.stringify(out));
