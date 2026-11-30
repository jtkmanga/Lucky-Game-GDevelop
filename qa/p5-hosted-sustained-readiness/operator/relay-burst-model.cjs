'use strict';
// Execute only with the trusted pinned secure-server source; mocked I/O.
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
if(!process.argv[2])throw Error('Pass pinned secure-server.cjs');
const text=readFileSync(process.argv[2],'utf8');
const start=text.indexOf('let relayTimer=null,relayBusy=false,relayTicks=0;');
const end=text.indexOf('// The shared queue owns',start);
assert(start>=0&&end>start);
const invoke=new Function('store','rooms','shuttingDown','OWNER_ID','setTimeout','refreshRoomStarts','advance','crypto','console',
  text.slice(start,end)+'\nreturn pollRelay;');
async function replay({size,serviceMs,formingMs=0,queryMs=0,spreadMs=0,deadlines=[]}){
 let now=0,timers=[],remaining=size,late=0,lastCommitAt=0,empty=0;
 const selected=[],refresh=[],rooms=new Map(),commands=[];
 for(let i=0;i<size;i++){
  const id=String(i).padStart(3,'0'),uid='u'+id;
  rooms.set(id,{mode:'free',busy:false,halted:false,revision:1,leaseEpoch:1,game:{over:false,current:0},seats:[{uid}],deadline:deadlines[i]??Infinity});
  commands.push({room_id:id,uid,revision:'1',lease_epoch:'1',generation:'g',availableAt:i*spreadMs});
 }
 const store={rollMailbox:{async ready(){
   now+=queryMs;
   const ready=commands.filter(c=>c.availableAt<=now&&rooms.get(c.room_id).deadline>now).slice(0,16);
   selected.push(ready.length);if(!ready.length)empty++;
   for(const c of ready)commands.splice(commands.indexOf(c),1);
   return ready;
 },async prune(){}}};
 const poll=invoke(store,rooms,false,'owner',
  (fn,delay)=>{timers.push({fn,at:now+delay});return {};},
  async()=>{refresh.push(now);now+=formingMs;},
  async room=>{remaining--;if(now>=room.deadline){late++;return;}now+=serviceMs;lastCommitAt=now;},
  {randomInt:()=>3},{error:(...args)=>{throw Error(args.join(' '));}});
 poll();
 for(let i=0;i<1000&&remaining;i++){const t=timers.shift();now=t.at;await t.fn();}
 assert.equal(remaining,0,'all modeled commands exercised');
 const t=timers.shift();now=t.at;await t.fn(); // measure next refresh after last command
 return {lastCommitAt,late,empty,batches:selected.filter(Boolean),maxRefreshGap:Math.max(...refresh.slice(1).map((x,i)=>x-refresh[i]))};
}
(async()=>{
 const fast=await replay({size:63,serviceMs:20}),mid=await replay({size:63,serviceMs:50}),
   slow=await replay({size:63,serviceMs:100});
 assert.deepEqual(fast.batches,[16,16,16,15]);
 assert.deepEqual([fast.lastCommitAt,mid.lastCommitAt,slow.lastCommitAt],[1660,3550,6700]);
 assert.deepEqual([fast.maxRefreshGap,mid.maxRefreshGap,slow.maxRefreshGap],[420,900,1700]);
 const deadline=await replay({size:16,serviceMs:150,deadlines:[Infinity,...Array(15).fill(200)]});
 assert.equal(deadline.late,15);
 const stressed=await replay({size:63,serviceMs:175,formingMs:120,queryMs:40});
 const staggered=await replay({size:63,serviceMs:175,formingMs:120,queryMs:40,spreadMs:250});
 assert.equal(stressed.maxRefreshGap,3060);
 assert(staggered.maxRefreshGap<stressed.maxRefreshGap);
 console.log(JSON.stringify({fast,mid,slow,deadline,stressed,staggered},null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
