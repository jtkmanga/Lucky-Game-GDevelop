'use strict';
const {create,turn,timeout}=require(process.argv[2]);
const {encode,decode}=require('./limited-profile/runtime/backend/railway/peer-turn-wire.cjs');
const assert=require('node:assert/strict');
let seed=0x9b282f41;
const rng=()=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296;};
const roomId='00000000-0000-4000-8000-000000000001',owner='00000000-0000-4000-8000-000000000002';
const bytes=x=>Buffer.byteLength(JSON.stringify(x));
const stat={turns:0,exact:0,scoreWins:0,fullBytes:0,deltaBytes:0,fullOver4096:0,deltaOver4096:0,maxFull:0,maxDelta:0};
for(let n=0;n<250;n++){
 let state=create(['QA ก','QA ข','QA ค','QA ง'],'free',rng,n%5+1);
 for(let revision=1;revision<=140&&!state.over;revision++){
  const previous=structuredClone(state),actor=state.current;
  let event;
  if(revision%9===0){timeout(state);event={type:'timeout'};}
  else {const dice=1+Math.floor(rng()*6);event={type:'roll',actor,dice,outcome:turn(state,dice,rng)};}
  if(state.events.length>40) state.events=state.events.slice(-40);
  const frame={op:'peerTurn',owner,roomId,epoch:'1',revision,deadline:state.over?null:1796123456789,event};
  const full=bytes({...frame,game:state}),wire=encode(previous,state);
  assert.ok(wire);assert.deepEqual(decode(previous,wire),state);
  assert.equal(decode({...previous,events:[...previous.events,'stale']},wire),null);
  const delta=bytes({...frame,wire});
  stat.turns++;stat.exact++;
  if(state.over)stat.scoreWins++;
  stat.fullBytes+=full;stat.deltaBytes+=delta;
  if(full>4096)stat.fullOver4096++;
  if(delta>4096)stat.deltaOver4096++;
  stat.maxFull=Math.max(full,stat.maxFull);stat.maxDelta=Math.max(delta,stat.maxDelta);
 }
}
console.log(JSON.stringify(stat));
