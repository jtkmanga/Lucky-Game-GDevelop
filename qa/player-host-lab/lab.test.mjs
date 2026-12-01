import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {createAuthority} from './authority.mjs';
import {startLab} from './server.mjs';
import {exercise,request} from './browser.mjs';
import {nextSeat} from './protocol.mjs';

const rulesPath=resolve(process.env.LUCKY_RULES_PATH);
const rules=createRequire(import.meta.url)(rulesPath);
test('Pure and Hybrid, same rules and control flow over memory DataChannel facade + real HTTP authority',async()=>{
 const lab=await startLab({rulesPath});
 try{
  const result=await exercise({rules,rtc:false,base:lab.origin});
  for(const r of [result.pure,result.hybrid]){
    assert.equal(r.fabric,'memory');assert.equal(r.survivors,3);assert.ok(r.finalRevision>=16);assert.ok(r.skips>=1);
  }
  assert.equal(result.hybrid.retainedAccepted,true);assert.equal(result.pure.retainedAccepted,false);
  assert.equal(result.audit.dbCalls,0);
  console.log(JSON.stringify({...result,http:lab.metrics}));
 }finally{await lab.close();}
});
test('Hybrid trust boundary: actor, idempotence, stale host, deadline, signer, result ledger', async()=>{
 let now=10_000;
 const a=await createAuthority(rules,{now:()=>now,random:max=>max===6?5:11,seed:13});
 const req=(x)=>({room:x.room,epoch:x.epoch,rev:x.rev});
 const start=(await a.snapshot()).data;
 const input=req(start);
 await assert.rejects(async()=>a.submit('unknown',input),/AUTH/);
 await assert.rejects(()=>a.submit(a.tokens[1],input),/ACTOR/);
 await assert.rejects(async()=>a.submit(a.tokens[0],{...input,points:9000}),/INTENT_FIELDS/);
 await assert.rejects(async()=>a.submit(a.tokens[0],{...input,dice:6}),/INTENT_FIELDS/);
 await assert.rejects(()=>a.submit(a.tokens[0],input,true),/CLOCK/);
 await assert.rejects(()=>a.migrateAfterConfirmedLoss([0,1,2]),/HOST_STILL_ACTIVE/);
 assert.throws(()=>nextSeat([1,2]),/NO_MAJORITY/);
 const both=await Promise.allSettled([a.submit(a.tokens[0],input),a.submit(a.tokens[0],input)]);
 assert.equal(both.filter(x=>x.status==='fulfilled').length,1);
 assert.match(both.find(x=>x.status==='rejected').reason.message,/FENCE/);
 const [success]=both.filter(x=>x.status==='fulfilled');
 const {sig,...body}=success.value;
 const key=await crypto.subtle.importKey('jwk',a.publicKey,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 const verify=v=>crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,Buffer.from(sig,'base64url'),new TextEncoder().encode(JSON.stringify(v)));
 assert.equal(await verify(body),true);
 assert.equal(await verify({...body,data:{...body.data,dice:1}}),false);
 const replacement=(await a.migrateAfterConfirmedLoss([1,2,3])).data;
 assert.equal(replacement.host,1);assert.equal(replacement.rev,1);
 await assert.rejects(()=>a.submit(a.tokens[0],input),/FENCE/);
 now=replacement.deadline;
 await assert.rejects(()=>a.submit(a.tokens[1],req(replacement)),/CLOCK/);
 await assert.rejects(()=>a.submit(a.tokens[0],req(replacement),true),/ACTOR/);
 const skipped=(await a.submit(a.tokens[1],req(replacement),true)).data;
 assert.equal(skipped.kind,'skip');assert.equal(Object.hasOwn(skipped,'dice'),false);
 let state;
 for(let i=0;i<500;i++){
  state=(await a.snapshot()).data;
  if(state.game.over)break;
  await a.submit(a.tokens[state.game.current],req(state));
 }
 assert.equal(state.game.over,true);assert.equal(a.ledger.size,1);assert.equal(a.audit.settlements,1);
 const ledger=a.ledger.get(state.room);
 assert.equal(ledger.winner,state.game.winner);
 assert.deepEqual(ledger.points,state.game.players.map(p=>p.score));
 await assert.rejects(()=>a.submit(a.tokens[state.game.current],req(state)),/FINISHED/);
 assert.equal(a.ledger.size,1);assert.equal(a.audit.clientSuppliedScores,0);
});
test('Local HTTP adapter never exposes a score write endpoint',async()=>{
 const lab=await startLab({rulesPath});
 try{await request(lab.origin,'/fixture',{});await assert.rejects(()=>request(lab.origin,'/scores',{uid:0,points:999}),/NO_ROUTE/);
 await assert.rejects(()=>request(lab.origin,'/driver',{kind:'audit'},'x'.repeat(32)),/AUTH/);
 const denial=await fetch(lab.origin+'/',{headers:{origin:'https://different.invalid'}});assert.equal(denial.status,403);
 }finally{await lab.close();}
});

test('83-byte packed receipt preserves turn and timeout, rejects cross-room/time replay and edited payload', async()=>{
 const {encode,decode}=await import('./packed-receipt.mjs');
 const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
 const ctx={room:'test-room-a',origin:1800000000000};
 const evt={room:ctx.room,epoch:3,rev:215,actor:2,kind:'roll',dice:6,salt:4294967294,deadline:ctx.origin+20000};
 const packet=await encode(ctx,evt,key.privateKey);
 assert.equal(packet.length,83);assert.deepEqual(await decode(ctx,packet,key.publicKey),evt);
 const framed=Buffer.concat([Buffer.from([2,83]),packet,Buffer.from([9])]).subarray(2,85);
 assert.deepEqual(await decode(ctx,framed,key.publicKey),evt);
 await assert.rejects(()=>decode({...ctx,room:'test-room-b'},packet,key.publicKey),/INVALID_PACKED_RECEIPT/);
 await assert.rejects(()=>decode({...ctx,origin:ctx.origin+1},packet,key.publicKey),/INVALID_PACKED_RECEIPT/);
 const altered=packet.slice();altered[10]=1;
 await assert.rejects(()=>decode(ctx,altered,key.publicKey),/INVALID_PACKED_RECEIPT/);
 const {dice:_dice,salt:_salt,...body}=evt;
 const skip={...body,kind:'skip'};
 assert.deepEqual(await decode(ctx,await encode(ctx,skip,key.privateKey),key.publicKey),skip);
});
