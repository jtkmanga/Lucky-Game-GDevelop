import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';
import {encodeCheckpoint,restoreCheckpoint,pack,queue} from './group.mjs';
import {encodeAction,applyAction} from '../compact-replay-qa/codec.mjs';
import {starting,entropy} from '../protocol.mjs';
const require=createRequire(import.meta.url);
const {Client}=require(process.env.LUCKY_PG_MODULE || 'pg');
const rules=require(process.env.LUCKY_RULES_PATH);
const port=Number(process.env.LUCKY_WIRE_PORT), password=process.env.LUCKY_WIRE_PW;
assert.ok(port>=55000&&port<56000&&/^[a-f0-9]{48}$/.test(password)&&!process.env.RAILWAY_ENVIRONMENT_ID);
const open=async()=>{const c=new Client({host:'127.0.0.1',port,database:'lucky_wire_lab',user:'lucky_wire_lab',password,connectionTimeoutMillis:2000});await c.connect();return c;};
const a=await open(), w=await open();
const q=entries=>w.query({name:'commit_v1',text:'CALL batch_qa.commit_turns($1)',values:[pack(entries)]});
const cpsizes=[],metric=xs=>{const sorted=xs.toSorted((a,b)=>a-b);return {mean:xs.reduce((a,b)=>a+b,0)/xs.length,p95:sorted[Math.ceil(xs.length*.95)-1],max:sorted.at(-1)};};
const initial=(room,vip)=>{const s=starting(rules,1800000000000,8023);
 if(vip)s.game=rules.create(['QA A','QA B'],'vip',entropy(8023));
 return {...s,room:'batch-room-'+room};
};
const makeEvent=(room,state,checkpointEvery=16)=>{
 const rev=state.rev+1;
 const salt=Math.imul(rev,2654435761)>>>0;
 const move=encodeAction({dice:rev===5?0:1+(salt>>>16)%6,salt,deadline:1800000020000+rev*10000+(rev>=5?10000:0)});
 const next=applyAction(rules,state,rev,move);
 const checkpoint=(next.game.over||rev%checkpointEvery===0)?encodeCheckpoint(next):null;
 const awards=next.game.over?[0,1,2,3].map(i=>next.game.players[i]?.score??0):null;
 if(checkpoint){
   cpsizes.push([Buffer.byteLength(JSON.stringify(next)),checkpoint.length]);
   assert.deepEqual(restoreCheckpoint(checkpoint),next);
 }
 return {room,epoch:state.epoch,rev,move,next,checkpoint,awards};
};
const fault=async()=>{
 const start=initial(1,false), start2=initial(2,false);
 const x=makeEvent(1,start), y=makeEvent(2,start2);
 await assert.rejects(q([x,{...y,epoch:2}]),/fenced room/); // pending room 1 rolls back with room 2
 assert.deepEqual((await a.query('SELECT rev FROM batch_qa.room ORDER BY room LIMIT 2')).rows,[{rev:0},{rev:0}]);
 const lost=queue({holdMs:2,write:async batch=>{await q(batch);throw Error('ack lost after actual commit');}});
 const unsent=await Promise.allSettled([lost(x),lost(y)]);
 assert.ok(unsent.every(e=>e.status==='rejected'&&e.reason.message==='ack lost after actual commit'));
 const fresh=await open();
 try {
 const rows=(await fresh.query('SELECT room,rev,move FROM batch_qa.tail WHERE room<=2 ORDER BY room')).rows;
 assert.deepEqual(rows,[x,y].map(e=>({room:e.room,rev:e.rev,move:e.move})));
 for(const [i,s] of [start,start2].entries())assert.deepEqual(applyAction(rules,s,rows[i].rev,rows[i].move),[x,y][i].next);
 }finally{await fresh.end();}
 await assert.rejects(q([x,y]),/fenced room/);
};
const run=async({tps,holdMs,mix,checkpointEvery=16})=>{
 await a.query('TRUNCATE batch_qa.award,batch_qa.tail,batch_qa.room;INSERT INTO batch_qa.room(room) SELECT generate_series(1,96)');
 const moves=[], scores=[];let turns=0;
 for(let room=1;room<=96;room++){
   const vip=mix&&room%3!==0; // 64 VIP2 + 32 Free4 => equal number of players by mode
   let state=initial(room,vip);
   while(!state.game.over){
     assert.ok(state.rev<220);
     const e=makeEvent(room,state,checkpointEvery);
     (moves[state.rev]??=[]).push(e);state=e.next;
   }
   for(const p of state.game.players)assert.equal(p.score,p.luckyEarned+(p.id===state.game.winner?10:0));
   scores.push(...state.game.players.filter(p=>p.score).map(p=>({room,seat:p.id+1,points:p.score})));
 }
 const events=moves.flat();
 const before=[w.connection.stream.bytesWritten,w.connection.stream.bytesRead];
 const times=[],sizes=[],pending=[];let checkpointsUp=0;
 const offer=queue({holdMs,write:async batch=>{
   sizes.push(batch.length);
   checkpointsUp+=batch.reduce((s,e)=>s+(e.checkpoint?.length??0),0);
   await q(batch);
 }});
 const time=performance.now();
 for(const e of events){
   const wait=time+turns*1000/tps-performance.now();
   if(wait>0)await delay(wait);
   const begin=performance.now();
   pending.push(offer(e).then(()=>times.push(performance.now()-begin),error=>error));
   turns++;
 }
 const finished=await Promise.all(pending);
 const errors=finished.filter(x=>x instanceof Error);
 assert.deepEqual(errors.map(x=>x.message),[]);
 assert.equal(times.length,events.length);
 assert.deepEqual((await a.query('SELECT room,seat,points FROM batch_qa.award ORDER BY room,seat')).rows,scores);
 const db=(await a.query('SELECT room,rev,cp,snapshot FROM batch_qa.room WHERE closed ORDER BY room')).rows;
 assert.equal(db.length,96);
 const finals=new Map(events.filter(e=>e.awards).map(e=>[e.room,e]));
 for(const r of db){const e=finals.get(r.room);assert.equal(r.rev,e.rev);assert.equal(r.cp,e.rev);assert.deepEqual(restoreCheckpoint(r.snapshot),e.next);}
 assert.equal((await a.query('SELECT count(*)::int n FROM batch_qa.tail')).rows[0].n,0);
 const [up,down]=[w.connection.stream.bytesWritten,w.connection.stream.bytesRead].map((v,i)=>v-before[i]);
 return {tps,holdMs,mix,turns,batches:sizes.length,confirmed:times.length,checkpointEvery,
   batchSize:metric(sizes),acceptedToDurableP95ms:metric(times).p95,maxMs:metric(times).max,
   pgUpPerTurn:up/turns,pgDownPerTurn:down/turns,checkpointUpPerTurn:checkpointsUp/turns,
   roomsSettled:db.length,awardRows:scores.length};
};
try{
 const version=+(await a.query('SHOW server_version_num')).rows[0].server_version_num;
 assert.ok(version>=170000&&version<180000);
 assert.equal((await a.query('SHOW fsync')).rows[0].fsync,'on');
 assert.equal((await a.query('SHOW synchronous_commit')).rows[0].synchronous_commit,'on');
 await a.query(await readFile(new URL('./packed.sql',import.meta.url),'utf8'));
 await a.query('INSERT INTO batch_qa.room(room) VALUES(1),(2)');
 await fault();
 const variants=[];
 for(const plan of (process.env.LUCKY_CHECKPOINT_32==='1'?[{tps:375,holdMs:80,mix:true,checkpointEvery:32}]:[{tps:250,holdMs:40,mix:false},{tps:250,holdMs:80,mix:false},{tps:375,holdMs:80,mix:true},{tps:375,holdMs:120,mix:true}])){
   variants.push(await run(plan));
 }
 console.log(JSON.stringify({version,variants,
   checkpoints:{rawBytes:metric(cpsizes.map(c=>c[0])),encodedBytes:metric(cpsizes.map(c=>c[1])),roundTrips:cpsizes.length},
   faults:['whole batch rolled back on stale epoch','uncertain ACK withheld for both rooms','fresh client replay exact actions','duplicate rejected']},null,2));
}finally{await w.end();await a.end();}
